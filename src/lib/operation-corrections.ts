import type { BusinessCommand, Command, Data, LocalOperation, OperationRecord, Profile } from '../types';

export const CORRECTION_WINDOW_MS = 5 * 60 * 60 * 1000;
export const editableOperations = new Set<string>(['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products','manager.entrust','manager.allocate','manager.family.allocate','manager.deposit','manager.inventory','stock.supply','stock.inventory','stock.reserve','stock.loss','inventory.record','debt.create','debt.settle','punishment.propose','absence.create','payroll.close','payroll.payment','payroll.correct','payroll.pay','consignment.create','consignment.withdraw','consignment.cancel']);
const managerOperations = new Set<string>(['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products','manager.deposit','manager.inventory','debt.create','debt.settle','punishment.propose','stock.loss','consignment.create','consignment.withdraw','consignment.cancel']);
export const operationDeadline = (operation: Pick<OperationRecord, 'createdAt' | 'expiresAt'>) => operation.expiresAt ? Math.min(Date.parse(operation.expiresAt),Date.parse(operation.createdAt)+CORRECTION_WINDOW_MS) : Date.parse(operation.createdAt) + CORRECTION_WINDOW_MS;
export const operationExpired = (operation: Pick<OperationRecord, 'createdAt' | 'expiresAt'>, now = Date.now()) => !Number.isFinite(operationDeadline(operation)) || now >= operationDeadline(operation);
export const canCorrectOperation = (operation: OperationRecord, profile: Profile) => !operation.deleted && editableOperations.has(operation.command.type) && (profile.role === 'admin' || profile.role === 'manager' && operation.author === profile.id && managerOperations.has(operation.command.type));

const withoutOperations = (data: Data): Data => { const copy = structuredClone(data); delete copy.operations; return copy; };
export function captureOperation(source: Data, data: Data, command: BusinessCommand, profile: Profile, now: string, generatedIds: string[], replay?: boolean) {
  if (replay || data.correctionVersion !== 1) return;
  const operations = data.operations || [];
  const operation: LocalOperation = { id: generatedIds.at(-1)!, author: profile.id, command: structuredClone(command), createdAt: now, version: 1, deleted: false, revisions: [], beforeData: withoutOperations(source), generatedIds };
  const parentTime = command.type === 'payroll.correct' ? source.payPeriods?.find(row=>row.id===command.payload.id)?.closedAt : command.type === 'day.products' ? source.closures.find(row=>row.date===command.payload.date)?.closedAt : undefined;
  if(parentTime) operation.expiresAt=new Date(Date.parse(parentTime)+CORRECTION_WINDOW_MS).toISOString();
  // Server snapshots omit local rollback data; only the demo uses it. Remote
  // corrections are checked and replayed inside the PostgreSQL transaction.
  data.operations = [...operations, operation];
}

export function checkLegacyCorrectionWindow(data: Data, command: BusinessCommand, now: string) {
  if (data.correctionVersion !== 1) return;
  const payload = command.payload as { id?: string; date?: string };
  let at: string | undefined;
  switch (command.type) {
    case 'sheet.reverse': at = data.sheets.find(row => row.id === payload.id)?.createdAt; break;
    case 'stock.receipt.reverse': at = data.stockReceipts?.find(row => row.id === payload.id)?.createdAt; break;
    case 'inventory.reverse': at = data.inventories?.find(row => row.id === payload.id)?.createdAt; break;
    case 'punishment.cancel': at = data.punishments?.find(row => row.id === payload.id)?.createdAt; break;
    case 'attendance.correct': at = data.attendance?.find(row => row.id === payload.id)?.createdAt; break;
    case 'payroll.correct': at = data.payPeriods?.find(row => row.id === payload.id)?.closedAt; break;
    case 'day.products': at = data.closures.find(row => row.date === payload.date)?.closedAt; break;
    case 'manager.reverse': {
      const operation = data.operations?.find(row => row.command.type.startsWith('manager.') && (row.command.payload as { id?: string }).id === payload.id);
      at = operation?.createdAt; break;
    }
    default: return;
  }
  if (at && operationExpired({ createdAt: at }, Date.parse(now))) throw new Error('Délai de 5 heures dépassé : modification et suppression verrouillées. Le délai part de l’enregistrement initial.');
}

type Apply = (data: Data, command: Command, profile: Profile, options?: { uid: () => string; now: string; replay?: boolean }) => Data;
export function applyOperationCorrection(source: Data, command: Extract<Command, { type: 'operation.edit' | 'operation.delete' }>, profile: Profile, options: { uid: () => string; now: string } | undefined, apply: Apply): Data {
  if (source.correctionVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
  const records = structuredClone(source.operations || []) as LocalOperation[];
  const index = records.findIndex(row => row.id === command.payload.id);
  const operation = records[index];
  if (!operation || !canCorrectOperation(operation, profile)) throw new Error('Votre rôle ne permet pas de corriger cette opération.');
  if (profile.role === 'manager' && operation.command.type === 'punishment.propose' && source.punishments?.some(row => row.id === (operation.command.payload as { id: string }).id && row.status !== 'proposed')) throw new Error('Cette punition a été traitée : sa correction est réservée à l’administrateur.');
  // Après la décision de l'administrateur (approuvée ou rejetée), le gérant
  // ne corrige plus son enregistrement : seule l'administration le peut,
  // la décision étant alors rejouée sur les valeurs corrigées.
  if (profile.role === 'manager' && operation.command.type === 'stock.loss'
    && source.movements.some(row => row.id === (operation.command.payload as { id: string }).id
      && row.approvalStatus && row.approvalStatus !== 'pending' && row.decidedBy)) {
    throw new Error('Cette casse ou fuite a déjà été traitée par l’administrateur : sa correction lui est réservée.');
  }
  if (profile.role === 'manager' && operation.command.type === 'consignment.create'
    && (source.consignments || []).some(row => row.id === (operation.command.payload as { id: string }).id
      && row.approvalStatus && row.approvalStatus !== 'pending' && row.decidedBy)) {
    throw new Error('Cette consignation a déjà été traitée par l’administrateur : sa correction lui est réservée.');
  }
  const now = options?.now || new Date().toISOString();
  if (operationExpired(operation, Date.parse(now))) throw new Error('Délai de 5 heures dépassé : modification et suppression verrouillées. Le délai part de l’enregistrement initial.');
  if (operation.version !== command.payload.version) throw new Error('Cette opération a déjà changé. Actualisez avant de la corriger.');
  if (command.payload.reason.trim().length < 5 || command.payload.reason.trim().length > 500) throw new Error('Indiquez un motif de correction de 5 à 500 caractères.');
  // Only the demo has replay snapshots. The connected store executes these
  // commands online directly and never queues an expiring correction.
  if (!operation.beforeData) throw new Error('Connectez-vous à Internet pour corriger cette opération.');
  const before = structuredClone(operation.command);
  const originalAuthor = operation.author === profile.id ? profile : {id:operation.author,name:'Auteur de la saisie',role:managerOperations.has(operation.command.type)?'manager' as const:'admin' as const};
  if (command.type === 'operation.edit') {
    const originalId = (operation.command.payload as { id?: string }).id;
    if (originalId !== (command.payload.payload as { id?: string }).id) throw new Error('L’identité d’une opération ne peut pas être modifiée.');
    operation.command = { type: operation.command.type, payload: command.payload.payload } as BusinessCommand;
  } else {
    operation.deleted = true;
    if (operation.command.type === 'punishment.propose') for (const row of records.slice(index+1)) if ((row.command.type === 'punishment.validate' || row.command.type === 'punishment.cancel') && row.command.payload.id === operation.command.payload.id) { row.deleted=true;row.version++; }
    if (operation.command.type === 'stock.loss' || operation.command.type === 'consignment.create') {
      const decisionType = operation.command.type === 'stock.loss' ? 'stock.loss.decide' : 'consignment.decide';
      for (const row of records.slice(index+1)) if (row.command.type === decisionType && row.command.payload.id === operation.command.payload.id) { row.deleted=true;row.version++; }
    }
  }
  operation.version++;
  operation.revisions.push({ version: operation.version, author: profile.id, changedAt: now, reason: command.payload.reason.trim(), before, after: operation.deleted ? null : structuredClone(operation.command) });
  let current = structuredClone(operation.beforeData);
  for (let i = index; i < records.length; i++) {
    const row = records[i];
    if (row.deleted) continue;
    row.beforeData = withoutOperations(current);
    let sequence = 0;
    const generated: string[] = [];
    const uid = () => { const id = row.generatedIds?.[sequence] || `${row.id}:replay:${sequence}`; sequence++; generated.push(id); return id; };
    const author = row.author === profile.id ? profile : row.author === originalAuthor.id ? originalAuthor : {id:row.author,name:'Auteur de la saisie',role:'admin' as const};
    try { current = apply(current, row.command, author, { uid, now: row.createdAt, replay: true }); }
    catch (error) { throw new Error(`Correction impossible : une opération liée (${row.command.type}) doit être vérifiée. ${(error as Error).message}`); }
    row.generatedIds = generated;
    if (i !== index) row.version++;
  }
  current.operations = records;
  current.payslipArchives = [...(source.payslipArchives || []), ...(source.payslips || []).filter(slip => JSON.stringify(current.payslips?.find(row => row.id === slip.id)?.snapshot) !== JSON.stringify(slip.snapshot)).map(slip => ({ ...structuredClone(slip), id: `${slip.id}:archive:${operation.version}`, reason: `Avant correction · ${slip.reason}`, archived: true }))];
  current.audit = [{ id: options?.uid() || crypto.randomUUID(), date: now, actor: profile.name, action: command.type, detail: command.payload.reason }, ...source.audit];
  return current;
}
