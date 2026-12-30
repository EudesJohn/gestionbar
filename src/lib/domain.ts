import type { Command, Data, Debt, DailyProductTotal, Employee, ProductSalesEntry, Profile, Sheet } from '../types';
import { today, uid as newId } from './format';
import { custodyValue, lineAmount, pricedAmount, recoverableDebt, saleAmount } from './business';
import { applyFeatureCommand, regularizeRepayment,recoverPayrollDebt } from './feature-domain';
import { approvedEmployee, attendanceRequired, employedOn, isRestDay, recordAttendance, validateAttendance } from './attendance';
import { applyDailyReceiptCommand, receiptDay } from './daily-receipts';
import { applyOperationCorrection, captureOperation, checkLegacyCorrectionWindow } from './operation-corrections';
import { consignedQuantity, consignmentsOf, pendingConsignments, withdrawalMention } from './consignments';
import { approvalPending, approvalRejected } from './approvals';

export const activeSheets = (data: Data, date?: string) => data.sheets.filter(s => s.status === 'validated' && (!date || s.date === date));
export const salesValue = (sheet: Sheet) => sheet.mode === 'amount' ? sheet.merchandiseValue || 0 : sheet.lines.reduce((sum, l) => sum + lineAmount(l), 0);
export const receivedValue = (sheet: Sheet) => sheet.mode === 'amount' ? sheet.merchandiseValue || 0 : sheet.lines.reduce((sum, l) => sum + pricedAmount(l.received, l.price, l.priceQuantity), 0);
export const accountableValue = (sheet: Sheet) => sheet.mode === 'amount' || sheet.shortageBasis === 'received' ? receivedValue(sheet) : salesValue(sheet);
export const shortageValue = (sheet: Sheet) => accountableValue(sheet) - sheet.cash - sheet.momo - sheet.expense - sheet.credit;
// Unsold bottles remain available at their unit price. A case discount applies
// only to bottles actually sold as a complete case, never to the remainder.
export const remainingValue = (sheet: Sheet) => sheet.mode === 'amount'
  ? receivedValue(sheet) - salesValue(sheet)
  : sheet.lines.reduce((sum, line) => sum + pricedAmount(line.received - line.sold, line.price, line.priceQuantity), 0);
export const debtTotal = (data: Data, employeeId?: string) => data.debts.filter(d => !employeeId || (d.employeeId === employeeId && d.kind !== 'credit')).reduce((s, d) => s + d.balance, 0);
export function managerBalance(data: Data, managerId: string) {
  const entries = (data.managerLedger || []).filter(entry => entry.managerId === managerId);
  const sum = entries.reduce((s, e) => ({ merchandise: s.merchandise + e.merchandiseDelta, cash: s.cash + e.cashDelta, momo: s.momo + e.momoDelta }), { merchandise: 0, cash: 0, momo: 0 });
  return { ...sum, total: sum.merchandise + sum.cash + sum.momo };
}
export function managerFamilyBalance(data: Data, managerId: string) {
  const entries = data.managerLedger.filter(e => e.managerId === managerId);
  const merchandise = entries.reduce((n, e) => n + e.merchandiseDelta, 0);
  const sobebra = entries.reduce((n, e) => n + (e.sobebraDelta || 0), 0);
  const other = entries.reduce((n, e) => n + (e.otherDelta || 0), 0);
  const pending = activeSheets(data).filter(s => s.managerId === managerId && s.collectionStatus === 'pending');
  const pendingValue=pending.reduce((n,s)=>n+receivedValue(s),0);
  return { merchandise, sobebra, other, unallocated: merchandise - sobebra - other, pending: pendingValue,pendingCount:pending.length,
    accountable: merchandise, accountableSobebra: sobebra, accountableOther: other };
}
export function summary(sheets: Sheet[]) {
  return sheets.reduce((a, s) => ({ sales: a.sales + salesValue(s), cash: a.cash + s.cash, momo: a.momo + s.momo, shortage: a.shortage + s.shortage, expense: a.expense + s.expense, credit: a.credit + s.credit, deposit: a.deposit + s.deposit }), { sales: 0, cash: 0, momo: 0, shortage: 0, expense: 0, credit: 0, deposit: 0 });
}
export const productSalesAmount = (line: Pick<ProductSalesEntry, 'sold' | 'price' | 'priceQuantity' | 'amount'>) => line.amount ?? pricedAmount(line.sold, line.price, line.priceQuantity);
export const productCostAmount = (line: Pick<ProductSalesEntry, 'sold' | 'cost' | 'costAmount'>) => line.costAmount ?? line.sold * line.cost;
export function prepareDailyProductTotals(data: Data, sheets: Sheet[], counts: { productId: string; sold: number; casesSold: number }[]) {
  const details = new Map<string, { sold: number; casesSold: number; amount: number; costAmount: number }>();
  for (const sheet of sheets) for (const line of sheet.lines) {
    const saved = details.get(line.productId) || { sold: 0, casesSold: 0, amount: 0, costAmount: 0 };
    saved.sold += line.sold; saved.casesSold += line.casesSold || 0;
    saved.amount += lineAmount(line); saved.costAmount += line.sold * line.cost;
    details.set(line.productId, saved);
  }
  const rows: DailyProductTotal[] = [];
  let error = '';
  for (const count of counts) {
    const product = data.products.find(item => item.id === count.productId);
    if (!product) { error = 'Un produit sélectionné n’existe plus dans le catalogue.'; break; }
    const previous = details.get(product.id) || { sold: 0, casesSold: 0, amount: 0, costAmount: 0 };
    if (!Number.isSafeInteger(count.sold) || count.sold < previous.sold || !Number.isSafeInteger(count.casesSold) || count.casesSold < previous.casesSold) {
      error = `Le total vendu pour ${product.name} ne peut pas être inférieur aux quantités déjà détaillées sur les fiches.`; break;
    }
    const extraSold = count.sold - previous.sold;
    const extraCases = count.casesSold - previous.casesSold;
    if (extraCases * product.pack > extraSold || (product.family === 'other' && extraCases > 0)) {
      error = `Vérifiez le nombre de casiers et de bouteilles vendus pour ${product.name}.`; break;
    }
    if (!count.sold) continue;
    const extraAmount = saleAmount(product, extraSold, extraCases);
    rows.push({ productId: product.id, name: product.name, sold: count.sold, casesSold: count.casesSold, price: product.price, priceQuantity: product.priceQuantity ?? 1, cost: product.cost, casePrice: product.casePrice, amount: previous.amount + extraAmount, costAmount: previous.costAmount + extraSold * product.cost });
  }
  const expected = sheets.reduce((sum, sheet) => sum + salesValue(sheet), 0);
  const actual = rows.reduce((sum, row) => sum + row.amount, 0);
  if (!error && actual !== expected) error = `Les quantités saisies représentent ${actual} FCFA, alors que les fiches de la journée totalisent ${expected} FCFA. Ajustez les quantités de boissons ou de casiers.`;
  return { rows, expected, actual, error };
}
export function declaredProductSales(data: Data, from?: string, to?: string): ProductSalesEntry[] {
  const reports = (data.closures || []).filter(closure => closure.productTotals?.length && (!from || closure.date >= from) && (!to || closure.date <= to));
  const reportedDates = new Set(reports.map(closure => closure.date));
  const detailed = activeSheets(data).filter(sheet => !reportedDates.has(sheet.date) && (!from || sheet.date >= from) && (!to || sheet.date <= to)).flatMap(sheet => sheet.lines.map(line => ({ productId: line.productId, date: sheet.date, sold: line.sold, casesSold: line.casesSold || 0, price: line.price, priceQuantity: line.priceQuantity ?? 1, cost: line.cost, casePrice: line.casePrice, amount: lineAmount(line), costAmount: line.sold * line.cost })));
  return [...detailed, ...reports.flatMap(closure => (closure.productTotals || []).map(row => ({ ...row, date: closure.date })))];
}
export function payrollPreview(data: Data, employee: Employee, month: string, bonus = 0) {
  const debts = data.debts.filter(d => d.employeeId === employee.id && d.kind !== 'credit' && d.date.slice(0, 7) <= month && d.balance > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const outstanding = debts.reduce((s, d) => s + d.balance, 0);
  const deductions = Math.min(outstanding, Math.floor(employee.salary * data.settings.deductionCap / 100));
  let available = deductions;
  const allocations = debts.map(d => { const amount = Math.min(d.balance, available); available -= amount; return { debtId: d.id, amount }; }).filter(a => a.amount > 0);
  return { base: employee.salary, bonus, deductions, net: employee.salary + bonus - deductions, carry: outstanding - deductions, allocations };
}
export function allowed(profile: Profile, type: Command['type']) {
  if (profile.role === 'admin') return true;
  if (profile.role !== 'manager') return false;
  return ['operation.edit','operation.delete','employee.create','employee.depart','sheet.create','sheet.issue','sheet.reverse','debt.create','debt.settle','day.close','day.products','day.employee','day.finalize','manager.deposit','manager.inventory','punishment.propose','stock.loss','consignment.create','consignment.withdraw','consignment.cancel','stock.loss.decide','consignment.decide'].includes(type);
}
function ensure(test: unknown, message: string): asserts test { if (!test) throw new Error(message); }
function integer(value: number, label: string, max = 1_000_000_000) { ensure(Number.isSafeInteger(value) && value >= 0 && value <= max, `${label} : indiquez un entier positif ou nul (maximum ${max}).`); }
function dateValid(value: string) { ensure(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'Date invalide.'); ensure(value <= today(), 'La date ne peut pas être dans le futur.'); }
function employeeOf(data: Data, id: string) { const e = data.employees.find(e => e.id === id); ensure(e, 'Serveuse introuvable.'); return e; }
function productOf(data: Data, id: string) { const p = data.products.find(p => p.id === id); ensure(p, 'Produit introuvable.'); return p; }
function checkDebtLimit(data: Data, id: string, amount: number, kind: Debt['kind']) {
  if (kind === 'credit') return;
  ensure(debtTotal(data, id) + amount <= data.settings.debtLimit, 'Le plafond de dette de cette serveuse est dépassé.');
  if (kind === 'advance') ensure(data.debts.filter(d => d.employeeId === id && d.kind === 'advance').reduce((s, d) => s + d.balance, 0) + amount <= data.settings.advanceLimit, 'Le plafond des avances est dépassé.');
}

// Used for immediate local validation. The database independently validates every command.
export function applyCommand(source: Data, command: Command, profile: Profile, options?: { uid: () => string; now: string; replay?: boolean }): Data {
  ensure(allowed(profile, command.type), 'Votre rôle ne permet pas cette action.');
  if (command.type === 'operation.edit' || command.type === 'operation.delete') return applyOperationCorrection(source, command, profile, options, applyCommand);
  const data = structuredClone(source);
  const generatedIds: string[] = [];
  const generateId = options?.uid || newId;
  const uid = () => { const id = generateId(); generatedIds.push(id); return id; };
  const now = options?.now || new Date().toISOString();
  const reserveBefore = new Map(data.products.map(product => [product.id, { stock: product.stock, reserve: product.reserveStock }]));
  const reconcileReserve = () => {
    if (data.reserveVersion !== 1) return;
    for (const product of data.products) {
      const previous = reserveBefore.get(product.id);
      if (!previous) product.reserveStock = product.stock;
      else if (previous.reserve != null && product.stock !== previous.stock) {
        const delta = product.stock - previous.stock;
        const rejectedReserveLoss = command.type === 'stock.loss.decide'
          && data.movements.some(m => m.id === command.payload.id && m.type === 'loss' && m.lossSource === 'reserve');
        if (command.type === 'stock.supply' || command.type === 'stock.receipt.reverse' || (command.type === 'stock.loss' && command.payload.source === 'reserve') || rejectedReserveLoss) {
          ensure(previous.reserve + delta >= 0, command.type === 'stock.loss' ? 'La quantité déclarée dépasse la réserve disponible.' : 'La livraison a déjà été confiée au gérant. Annulez d’abord la remise.');
          product.reserveStock = previous.reserve + delta;
        } else product.reserveStock = Math.min(previous.reserve, product.stock);
      }
    }
  };
  if (!options?.replay) checkLegacyCorrectionWindow(source, command, now);
  if (applyFeatureCommand(data,command,profile,uid,now) || applyDailyReceiptCommand(data,command,profile,uid,now)) {
    reconcileReserve();
    data.audit.unshift({id:uid(),date:now,actor:profile.name,action:command.type,detail:command.type});captureOperation(source,data,command,profile,now,generatedIds,options?.replay);return data;
  }
  const modern = data.featureVersion === 4;
  let detail = '';
  switch (command.type) {
    case 'sheet.issue': {
      const c=command.payload; dateValid(c.date); const e=employeeOf(data,c.employeeId);
      ensure(!receiptDay(data,c.date),'Enregistrez directement le cash, le Momo et le manquant dans le point de la serveuse.');
      ensure(employedOn(e,c.date),'Cette serveuse n’est pas en service à cette date.');
      ensure(!isRestDay(e,c.date),'Jour de repos bloquant : aucune prise ne peut être enregistrée ce jour-là.');
      ensure(!data.attendance?.some(a=>a.employeeId===e.id&&a.date===c.date&&a.status!=='worked'),'Cette serveuse est déclarée au repos ou absente.');
      ensure(!data.closures.some(x=>x.date===c.date),'Cette journée est déjà clôturée.');
      ensure(!activeSheets(data,c.date).some(s=>s.employeeId===e.id&&s.managerId===profile.id&&s.collectionStatus!=='pending'),'Le point de cette serveuse est déjà enregistré pour la journée.');
      ensure(!data.sheets.some(s=>s.id===c.id),'Cette prise de marchandise existe déjà.');
      integer(c.merchandiseValue,'Produits pris');ensure(c.merchandiseValue>0,'Indiquez le montant de marchandise prise.');
      ensure(managerBalance(data,profile.id).merchandise>=c.merchandiseValue,'Le montant dépasse la valeur de marchandise confiée encore disponible au comptoir.');
      if(c.sobebraValue!==undefined||c.otherValue!==undefined){const sobebra=c.sobebraValue??0,other=c.otherValue??0;integer(sobebra,'Montant Sobebra');integer(other,'Montant autres produits');ensure(sobebra+other===c.merchandiseValue,'Les deux familles doivent correspondre au total pris.');const b=managerFamilyBalance(data,profile.id);ensure(b.unallocated===0,'L’administrateur doit répartir le solde initial entre Sobebra et Autres produits.');ensure(sobebra<=b.sobebra&&other<=b.other,'Le montant dépasse la marchandise disponible dans cette famille.');}
      data.sheets.push({id:c.id,date:c.date,employeeId:e.id,mode:'amount',merchandiseValue:c.merchandiseValue,sobebraValue:c.sobebraValue,otherValue:c.otherValue,managerId:profile.id,managerAssignment:'connected',collectionStatus:'pending',lines:[],cash:0,momo:0,expense:0,expenseNote:'',credit:0,client:'',clientCredits:[],deposit:0,note:'',shortage:0,shortageBasis:'amount',status:'validated',createdAt:now});
      data.managerLedger.push({id:uid(),managerId:profile.id,date:c.date,kind:'sales',merchandiseDelta:-c.merchandiseValue,sobebraDelta:-(c.sobebraValue||0),otherDelta:-(c.otherValue||0),cashDelta:0,momoDelta:0,employeeDebt:0,note:`Produits pris · ${e.name}`,sheetId:c.id});
      detail=e.name;break;
    }
    case 'employee.create': {
      const e = command.payload; const name = e.name.trim(); ensure(Array.from(name).length >= 2 && Array.from(name).length <= 150, 'Indiquez un nom de 2 à 150 caractères.'); integer(e.salary, 'Salaire'); dateValid(e.hiredOn);
      ensure(!data.employees.some(x => x.id === e.id), 'Cette serveuse existe déjà.');
      integer(e.restDay, 'Jour de repos', 6);
      data.employees.push({ id:e.id,name,phone:e.phone,sponsor:e.sponsor,hiredOn:e.hiredOn,restDay:e.restDay,color:e.color,salary:profile.role==='admin'?e.salary:0,status:'active',approvalStatus:profile.role==='admin'?'approved':'pending',requestedBy:profile.id,...(profile.role==='admin'?{approvedBy:profile.id,approvedAt:now,attendanceFrom:today()}: {}) }); detail = name; break;
    }
    case 'employee.approve': {
      const c=command.payload,e=employeeOf(data,c.id);ensure(e.approvalStatus==='pending','Cette demande d’embauche est déjà traitée.');integer(c.salary,'Salaire');ensure(c.salary>0,'Définissez le salaire mensuel.');dateValid(c.hiredOn);
      Object.assign(e,{approvalStatus:'approved',salary:c.salary,hiredOn:c.hiredOn,approvedBy:profile.id,approvedAt:now,attendanceFrom:today()});detail=e.name;break;
    }
    case 'employee.reject': {
      const c=command.payload,e=employeeOf(data,c.id);ensure(e.approvalStatus==='pending'&&c.reason.trim().length>=3,'Demande en attente et motif obligatoires.');Object.assign(e,{approvalStatus:'rejected',rejectionReason:c.reason.trim(),approvedBy:profile.id,approvedAt:now});detail=`${e.name} · ${c.reason}`;break;
    }
    case 'attendance.correct': {
      const c=command.payload,a=data.attendance?.find(a=>a.id===c.id);ensure(a&&c.reason.trim().length>=5,'Présence et motif détaillé obligatoires.');validateAttendance(data,a.employeeId,a.date,c.status,a.id);a.status=c.status;a.reason=c.reason.trim();detail=`${a.date} · ${employeeOf(data,a.employeeId).name} · ${c.reason}`;break;
    }
    case 'employee.depart': {
      const c = command.payload; const e = employeeOf(data, c.id); const reason = c.reason.trim(); dateValid(c.date);
      ensure(reason.length >= 3 && reason.length <= 500, 'Un motif de sortie de 3 à 500 caractères est nécessaire.');
      ensure(approvedEmployee(e) && e.status === 'active', 'Cette serveuse n’est pas en service.');
      ensure(e.releaseStatus !== 'pending', 'Une demande de libération est déjà en attente de l’administrateur.');
      ensure(c.date >= e.hiredOn, 'La sortie doit être postérieure à la prise de service.');
      ensure(!data.sheets.some(s => s.employeeId === e.id && s.status === 'validated' && s.date > c.date) && !data.attendance?.some(a => a.employeeId === e.id && a.date > c.date), 'Des journées sont déjà enregistrées après cette date de départ.');
      ensure(!data.payPeriods?.some(p => p.employeeId === e.id && ((p.status === 'closed' && p.endsOn > c.date) || (p.status === 'open' && p.startsOn > c.date))), 'Ce départ affecte une période déjà enregistrée.');
      if (profile.role === 'admin') {
        for (const p of data.payPeriods || []) if (p.employeeId === e.id && p.status === 'open') {
          p.endsOn = p.endsOn < c.date ? p.endsOn : c.date;
          const d = new Date(`${p.endsOn}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + p.delayDays); p.scheduledOn = d.toISOString().slice(0, 10);
        }
        Object.assign(e, { status: 'departed', departedOn: c.date, departureReason: reason, releaseStatus: 'approved', releaseRequestedOn: c.date, releaseReason: reason, releaseRequestedBy: profile.id, releaseDecidedBy: profile.id, releaseDecidedAt: now, releaseRejectionReason: undefined });
      } else {
        Object.assign(e, { releaseStatus: 'pending', releaseRequestedOn: c.date, releaseReason: reason, releaseRequestedBy: profile.id, releaseDecidedBy: undefined, releaseDecidedAt: undefined, releaseRejectionReason: undefined });
      }
      detail = `${e.name} — ${reason}`; break;
    }
    case 'employee.depart.approve': {
      const e = employeeOf(data, command.payload.id);
      ensure(approvedEmployee(e) && e.status === 'active' && e.releaseStatus === 'pending', 'Aucune demande de libération en attente pour cette serveuse.');
      const day = e.releaseRequestedOn; ensure(day && day >= e.hiredOn, 'Date de libération invalide.');
      ensure(!data.sheets.some(s => s.employeeId === e.id && s.status === 'validated' && s.date > day) && !data.attendance?.some(a => a.employeeId === e.id && a.date > day), 'Des journées sont déjà enregistrées après cette date de départ.');
      ensure(!data.payPeriods?.some(p => p.employeeId === e.id && ((p.status === 'closed' && p.endsOn > day) || (p.status === 'open' && p.startsOn > day))), 'Ce départ affecte une période déjà enregistrée.');
      for (const p of data.payPeriods || []) if (p.employeeId === e.id && p.status === 'open') {
        p.endsOn = p.endsOn < day ? p.endsOn : day;
        const d = new Date(`${p.endsOn}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + p.delayDays); p.scheduledOn = d.toISOString().slice(0, 10);
      }
      Object.assign(e, { status: 'departed', departedOn: day, departureReason: e.releaseReason, releaseStatus: 'approved', releaseDecidedBy: profile.id, releaseDecidedAt: now, releaseRejectionReason: undefined });
      detail = `${e.name} — ${e.releaseReason}`; break;
    }
    case 'employee.depart.reject': {
      const c = command.payload; const e = employeeOf(data, c.id); const reason = c.reason.trim();
      ensure(approvedEmployee(e) && e.status === 'active' && e.releaseStatus === 'pending', 'Aucune demande de libération en attente pour cette serveuse.');
      ensure(reason.length >= 3 && reason.length <= 500, 'Un motif de refus de 3 à 500 caractères est obligatoire.');
      Object.assign(e, { releaseStatus: 'rejected', releaseDecidedBy: profile.id, releaseDecidedAt: now, releaseRejectionReason: reason });
      detail = `${e.name} — ${reason}`; break;
    }
    case 'employee.delete': {
      ensure(profile.role === 'admin', 'Seul l’administrateur peut supprimer définitivement une serveuse.');
      const c = command.payload; const e = employeeOf(data, c.id); const reason = c.reason.trim();
      ensure(reason.length >= 3 && reason.length <= 500, 'Indiquez le motif de la suppression (3 à 500 caractères).');
      ensure(e.name !== 'Serveuse supprimée', 'Cette serveuse est déjà supprimée.');
      // Suppression définitive de l'identité, conservation anonymisée des
      // ventes, points, dettes et rapports passés : aucun solde fantôme.
      detail = `${e.name} — ${reason}`;
      Object.assign(e, { name: 'Serveuse supprimée', phone: '', sponsor: '', status: 'departed', departedOn: e.departedOn || today(), departureReason: reason, releaseStatus: 'approved' });
      break;
    }
    case 'profile.delete': throw new Error('La suppression d’un compte nécessite une connexion en ligne.');
    case 'employee.salary': {
      if(modern) ensure(!data.payPeriods?.some(p=>p.employeeId===command.payload.id&&p.status==='open'),'Clôturez les périodes ouvertes avant de modifier le salaire.');
      integer(command.payload.salary, 'Salaire'); const e = employeeOf(data, command.payload.id); e.salary = command.payload.salary; detail = e.name; break;
    }
    case 'product.create': {
      const p = { ...command.payload, name: command.payload.name.trim() }; ensure(Array.from(p.name).length >= 2 && Array.from(p.name).length <= 150, 'Indiquez un nom de produit de 2 à 150 caractères.');
      ensure(!data.products.some(x => x.name.toLocaleLowerCase() === p.name.toLocaleLowerCase()), 'Ce produit existe déjà.');
      integer(p.price, 'Prix de vente'); integer(p.cost, "Prix d’achat"); integer(p.stock, 'Stock initial'); integer(p.pack, 'Conditionnement', 1000); integer(p.threshold, 'Seuil'); ensure(p.pack > 0 && p.price > 0, 'Prix et conditionnement doivent être supérieurs à zéro.');
      p.priceQuantity ??= 1; integer(p.priceQuantity, 'Quantité du tarif', 1000); ensure(p.priceQuantity > 0, 'La quantité du tarif doit être comprise entre 1 et 1 000.');
      ensure(p.stockUnit === undefined || ['case', 'bottle'].includes(p.stockUnit), 'Unité de stock invalide.');
      if(modern){ensure(p.family==='sobebra'||p.family==='other','Famille invalide.');if(p.family==='sobebra'){integer(p.casePrice||0,'Prix casier',1_000_000_000_000);ensure((p.casePrice||0)>0,'Prix casier obligatoire.');}else{p.pack=1;p.casePrice=undefined;}p.stockUnit='bottle';data.inventoryBaselines||=[];data.inventoryBaselines.push({productId:p.id,quantity:p.stock,at:now});}
      data.products.push(p); if (p.stock) data.movements.push({ id: uid(), productId: p.id, quantity: p.stock, type: 'supply', date: today(), note: 'Inventaire initial' }); detail = p.name; break;
    }
    case 'stock.supply': {
      const p = productOf(data, command.payload.productId); const c = command.payload; integer(c.quantity, 'Quantité'); dateValid(c.date); ensure(c.quantity > 0 && c.note.trim(), 'Indiquez une quantité et le fournisseur.');
      if(modern){integer(c.purchaseAmount??c.quantity*p.cost,'Valeur d’achat',1_000_000_000_000);ensure((c.supplier||c.note).trim().length>=2,'Fournisseur obligatoire.');data.stockReceipts||=[];data.stockReceipts.push({id:c.id||uid(),productId:p.id,date:c.date,quantity:c.quantity,purchaseAmount:c.purchaseAmount??c.quantity*p.cost,supplier:c.supplier||c.note,reference:c.reference||'',cost:p.cost,price:p.price,priceQuantity:p.priceQuantity??1,createdAt:now});}
      p.stock += c.quantity; data.movements.push({ id: uid(), productId: p.id, quantity: c.quantity, type: 'supply', note: c.note, date: c.date,recordedAt:now }); detail = `${p.name} · +${c.quantity} bouteilles`; break;
    }
    case 'stock.inventory': {
      const c = command.payload; const p = productOf(data, c.productId); integer(c.actual, 'Stock réel'); dateValid(c.date); ensure(c.note.trim().length >= 3, 'Expliquez le comptage ou l’écart.');
      const diff = c.actual - p.stock; data.movements.push({ id: uid(), productId: p.id, quantity: diff, type: 'inventory', note: c.note, date: c.date }); p.stock = c.actual; detail = `${p.name} · écart ${diff}`; break;
    }
    case 'sheet.create': {
      const s = structuredClone(command.payload); const e = employeeOf(data, s.employeeId); dateValid(s.date);
      ensure(!receiptDay(data,s.date),'Enregistrez directement le cash, le Momo et le manquant dans le point de la serveuse.');
      ensure(approvedEmployee(e),'Cette embauche attend l’approbation de l’administrateur.');
      ensure((modern ? (!e.departedOn||s.date<=e.departedOn):e.status === 'active') && s.date >= e.hiredOn, 'Cette serveuse n’est pas en service à cette date.');
      ensure(!isRestDay(e, s.date), 'Jour de repos bloquant : aucune fiche ne peut être créée ce jour-là.');
      ensure(!data.closures.some(c => c.date === s.date), 'Cette journée est déjà clôturée.');
      ensure(!activeSheets(data, s.date).some(x => x.employeeId === s.employeeId), 'Cette serveuse a déjà une fiche validée ce jour.');
      if (s.mode === 'amount') {
        integer(s.merchandiseValue || 0, 'Marchandise prise'); ensure((s.merchandiseValue || 0) > 0, 'Indiquez le montant de marchandise prise.');
        if (s.importedValue !== null && s.importedValue !== undefined) { integer(s.importedValue, 'Produits importés'); ensure(s.importedValue <= s.merchandiseValue!, 'La part importée ne peut pas dépasser la marchandise prise.'); }
        s.managerId = s.managerAssignment === 'connected' || profile.role === 'manager' ? profile.id : s.managerId;
        ensure(s.managerId, 'Sélectionnez le compte du gérant.');
        const balance = managerBalance(data, s.managerId);
        ensure(balance.merchandise >= s.merchandiseValue!, 'Le montant dépasse la valeur de marchandise confiée encore disponible au comptoir.');
        s.lines = []; s.shortageBasis = 'amount';
        ensure(s.deposit === 0, 'Les dépôts sont enregistrés dans le compte du gérant.');
        s.clientCredits ||= [];
        ensure(s.clientCredits.length <= 20, 'Limite de 20 clients par fiche.');
        for (const c of s.clientCredits) { integer(c.amount, 'Dette client'); ensure(c.amount > 0 && c.client.trim().length >= 2 && c.client.length <= 150 && c.contact.length <= 80, 'Identifiez chaque client à crédit et son montant dû.'); }
        s.credit = s.clientCredits.reduce((sum, c) => sum + c.amount, 0);
        s.client = s.clientCredits.map(c => `${c.client}${c.contact ? ` · ${c.contact}` : ''}`).join(' ; ');
      } else {
      ensure(s.lines.length > 0, 'Ajoutez au moins un produit.');
      ensure(new Set(s.lines.map(l => l.productId)).size === s.lines.length, 'Un produit ne doit apparaître qu’une seule fois.');
      for (const l of s.lines) {
        const p = productOf(data, l.productId); integer(l.received, 'Quantité reçue', 100000); integer(l.sold, 'Quantité vendue', 100000);
        ensure(l.received > 0 && l.sold <= l.received, 'La quantité vendue ne peut pas dépasser la quantité reçue.');
        ensure(l.received <= p.stock - consignedQuantity(data, p.id), `Stock insuffisant : ${p.name} (${p.stock - consignedQuantity(data, p.id)} disponible, hors boissons consignées).`);
        l.price = p.price; l.priceQuantity = p.priceQuantity ?? 1; l.cost = p.cost;
        if(modern){integer(l.casesSold||0,'Casiers vendus');ensure((l.casesSold||0)*p.pack<=l.sold&&(p.family==='sobebra'||!l.casesSold),'Casiers vendus incohérents.');l.casePrice=p.casePrice;l.amount=saleAmount(p,l.sold,l.casesSold||0);p.stock-=l.sold;}else p.stock -= l.received;
      }
      }
      for (const key of ['cash', 'momo', 'expense', 'deposit', 'credit'] as const) integer(s[key], key);
      ensure(!s.expense || s.expenseNote.trim().length >= 3, 'Justifiez les dépenses.');
      ensure(!s.credit || (data.settings.creditAllowed && s.client.trim().length >= 2), 'Le crédit doit être autorisé et le client identifié.');
      ensure(s.deposit <= s.cash + s.momo, 'Le dépôt ne peut pas dépasser le total remis.');
      if (s.mode !== 'amount') {
        s.shortageBasis=modern?'sold':'received';
        if(modern){ensure(s.deposit===0,'Les dépôts sont enregistrés dans le compte du gérant.');s.managerId=profile.role==='manager'?profile.id:s.managerId;if(s.managerId)ensure(managerBalance(data,s.managerId).merchandise>=salesValue(s),'Confiez d’abord la marchandise au compte du gérant.');}
      }
      ensure(receivedValue(s) <= 1_000_000_000, 'La valeur totale de la fiche dépasse le maximum autorisé.');
      const shortage = shortageValue(s); ensure(shortage >= 0, 'Le total déclaré dépasse la marchandise prise. Corrigez les montants avant validation.');
      // A real shortage must always be recorded, even if it exceeds a warning limit.
      if (s.credit) checkDebtLimit(data, e.id, s.credit, 'credit');
      s.shortage = shortage; s.status = 'validated'; s.createdAt = now;
      data.sheets.push(s);
      for (const l of s.lines) if(!modern||l.sold) data.movements.push({ id: uid(), date: s.date, productId: l.productId, quantity: -(modern?l.sold:l.received), type: 'issue', sheetId: s.id, note: e.name,recordedAt:now });
      if (shortage) data.debts.push({ id: uid(), employeeId: e.id, date: s.date, kind: 'shortage', amount: shortage, balance: shortage, sheetId: s.id, note: `Manquant de la fiche du ${s.date}` });
      if (s.mode === 'amount') {
        data.managerLedger ||= [];
        data.managerLedger.push({ id: uid(), managerId: s.managerId!, date: s.date, kind: 'sales', merchandiseDelta: -s.merchandiseValue!, cashDelta: s.cash, momoDelta: s.momo, employeeDebt: s.shortage + s.credit, sheetId: s.id, note: `Fiche de ${e.name}` });
        for (const c of s.clientCredits || []) data.debts.push({ id: uid(), employeeId: e.id, date: s.date, kind: 'credit', amount: c.amount, balance: c.amount, sheetId: s.id, note: `${c.client}${c.contact ? ` · ${c.contact}` : ''}` });
      } else if (s.credit) data.debts.push({ id: uid(), employeeId: e.id, date: s.date, kind: 'credit', amount: s.credit, balance: s.credit, sheetId: s.id, note: s.client });
      if(modern&&s.mode!=='amount'&&s.managerId){const sobebra=s.lines.filter(l=>productOf(data,l.productId).family==='sobebra').reduce((n,l)=>n+lineAmount(l),0),total=salesValue(s);data.managerLedger.push({id:uid(),managerId:s.managerId,date:s.date,kind:'sales',merchandiseDelta:-total,sobebraDelta:-sobebra,otherDelta:-(total-sobebra),cashDelta:s.cash,momoDelta:s.momo,employeeDebt:s.shortage+s.credit,sheetId:s.id,note:`Fiche de ${e.name}`});}
      detail = `${e.name} · ${s.date}`; break;
    }
    case 'sheet.reverse': {
      const s = data.sheets.find(s => s.id === command.payload.id && s.status === 'validated'); ensure(s, 'Fiche introuvable ou déjà annulée.');
      ensure(command.payload.reason.trim().length >= 5, 'Un motif détaillé est obligatoire.');
      ensure(!data.closures.some(c => c.date === s.date), 'Une journée clôturée ne peut pas être annulée.');
      ensure(!s.collectionSheetId, 'Le point de cette prise est déjà enregistré : une régularisation est nécessaire.');
      ensure((s.mode !== 'amount'&&!modern) || profile.role === 'admin' || s.managerId === profile.id, 'Cette fiche appartient à un autre compte gérant.');
      if(modern)ensure(!data.inventories?.some(i=>i.kind==='periodic'&&!data.stockReversals?.some(r=>r.inventoryId===i.id)&&i.lines.some(l=>s.lines.some(x=>x.productId===l.productId)&&s.createdAt>l.openingAt&&s.createdAt<=i.createdAt)),'Fiche déjà rapprochée dans un inventaire : régularisation nécessaire.');
      ensure(!data.debts.some(d => d.sheetId === s.id && d.amount !== d.balance), 'Cette fiche comporte déjà un règlement. Une régularisation comptable est nécessaire.');
      s.status = 'reversed'; s.reversalReason = command.payload.reason;
      if (s.mode === 'amount'||(modern&&s.managerId)) {
        const ledger = (data.managerLedger || []).find(entry => entry.sheetId === s.id && entry.kind === 'sales'); ensure(ledger, 'Écriture comptoir introuvable.');
        const b = managerBalance(data, ledger.managerId);
        ensure(b.cash >= ledger.cashDelta && b.momo >= ledger.momoDelta, 'Des fonds ont déjà été déposés. Une régularisation comptable est nécessaire.');
        data.managerLedger!.push({ ...ledger, id: uid(), date: today(), kind: 'reversal', merchandiseDelta: -ledger.merchandiseDelta, sobebraDelta:-(ledger.sobebraDelta||0),otherDelta:-(ledger.otherDelta||0),cashDelta: -ledger.cashDelta, momoDelta: -ledger.momoDelta, employeeDebt: -ledger.employeeDebt, reversalOf: ledger.id, note: command.payload.reason });
      }
      for (const l of s.lines) { const quantity=modern&&l.amount!=null?l.sold:l.received;productOf(data, l.productId).stock += quantity; data.movements.push({ id: uid(), date: today(), productId: l.productId, quantity, type: 'reversal', sheetId: s.id, note: command.payload.reason,recordedAt:now }); }
      for (const d of data.debts.filter(d => d.sheetId === s.id)) { data.settlements.push({ id: uid(), debtId: d.id, amount: d.balance, date: today(), method: 'reversal', note: command.payload.reason }); d.balance = 0; }
      detail = command.payload.reason; break;
    }
    case 'debt.create': {
      const d = command.payload; employeeOf(data, d.employeeId); dateValid(d.date); integer(d.amount, 'Montant'); ensure(d.amount > 0 && d.note.trim().length >= 3, 'Indiquez un montant et un motif.');
      ensure(d.kind !== 'credit' || data.settings.creditAllowed, 'Les ventes à crédit sont désactivées.');
      if (d.kind !== 'shortage') checkDebtLimit(data, d.employeeId, d.amount, d.kind);
      data.debts.push({ ...d, balance: d.amount, sheetId: undefined }); detail = d.note; break;
    }
    case 'debt.settle': {
      const c = command.payload; const d = data.debts.find(d => d.id === c.id); ensure(d, 'Dette introuvable.'); integer(c.amount, 'Remboursement'); dateValid(c.date);
      const sourceSheet = data.sheets.find(s => s.id === d.sheetId);
      ensure((modern?!sourceSheet?.managerId:sourceSheet?.mode !== 'amount') || profile.role === 'admin' || sourceSheet?.managerId === profile.id, 'Cette dette appartient à un autre compte gérant.');
      ensure(c.date >= d.date, 'Le remboursement doit être postérieur à la dette.'); ensure(c.amount > 0 && c.amount <= d.balance+(modern?recoverableDebt(data,d.id):0), 'Le montant doit être compris entre 1 FCFA et le solde restant.');
      const ordinary=Math.min(c.amount,d.balance);
      if(modern){regularizeRepayment(data,d.id,ordinary,uid);recoverPayrollDebt(data,d.id,c.amount-ordinary,c.date,c.method,c.note,uid);}
      d.balance -= ordinary;if(ordinary)data.settlements.push({ id: uid(), debtId: d.id, amount: ordinary, method: c.method, date: c.date, note: c.note });
      if ((sourceSheet?.mode === 'amount'||modern) && sourceSheet?.managerId) { data.managerLedger ||= []; data.managerLedger.push({ id: uid(), managerId: sourceSheet.managerId, date: c.date, kind: 'repayment', merchandiseDelta: 0, cashDelta: c.method === 'cash' ? c.amount : 0, momoDelta: c.method === 'momo' ? c.amount : 0, employeeDebt: -ordinary, note: `Remboursement · ${employeeOf(data, d.employeeId).name}` }); }
      detail = `${employeeOf(data, d.employeeId).name} · ${c.amount} FCFA`; break;
    }
    case 'payroll.pay': {
      ensure(!modern,'Utilisez la période de paie et ses paiements partiels.');
      const c = command.payload; ensure(/^\d{4}-(0[1-9]|1[0-2])$/.test(c.month) && c.month <= today().slice(0, 7), 'Mois invalide.'); integer(c.bonus, 'Prime'); const e = employeeOf(data, c.employeeId);
      ensure(c.month >= e.hiredOn.slice(0, 7) && (!e.departedOn || c.month <= e.departedOn.slice(0, 7)), 'La serveuse n’était pas en contrat durant ce mois.');
      ensure(!data.payrolls.some(p => p.employeeId === e.id && p.month === c.month), 'Le salaire de ce mois a déjà été payé.');
      const p = payrollPreview(data, e, c.month, c.bonus); ensure(p.base > 0, 'Définissez d’abord le salaire de base.');
      for (const a of p.allocations) { const d = data.debts.find(d => d.id === a.debtId)!; d.balance -= a.amount; data.settlements.push({ id: uid(), debtId: d.id, amount: a.amount, date: today(), method: 'payroll', note: `Salaire ${c.month}` }); }
      data.payrolls.push({ id: uid(), employeeId: e.id, month: c.month, base: p.base, bonus: p.bonus, deductions: p.deductions, net: p.net, allocations: p.allocations, paidOn: today() }); detail = `${e.name} · ${c.month}`; break;
    }
    case 'day.products': {
      const c=command.payload;dateValid(c.date);
      const closure=data.closures.find(x=>x.date===c.date);ensure(closure,'Enregistrez le point de la journée avant de compléter le rapport produits.');
      ensure(!closure.productTotals?.length,'Le rapport produits de cette journée est déjà enregistré.');
      const sheets=activeSheets(data,c.date);
      ensure(profile.role==='admin'||sheets.some(s=>s.managerId===profile.id),'Cette journée appartient à un autre compte gérant.');
      ensure(c.productTotals.length<=100&&new Set(c.productTotals.map(r=>r.productId)).size===c.productTotals.length,'Liste des produits invalide.');
      const report=prepareDailyProductTotals(data,sheets,c.productTotals);ensure(!report.error,report.error);ensure(report.rows.length>0,'Indiquez les quantités vendues.');
      closure.productTotals=report.rows;detail=c.date;break;
    }
    case 'day.close': {
      const c = command.payload; dateValid(c.date); ensure(!data.closures.some(x => x.date === c.date), 'Journée déjà clôturée.');
      ensure(!receiptDay(data,c.date)||(activeSheets(data,c.date).length>0&&!activeSheets(data,c.date).some(s=>s.entrySource==='daily_receipt')),'Renseignez chaque serveuse puis validez les autres produits dans le point de la journée.');
      const controlled=attendanceRequired(data,c.date);
      if(controlled)recordAttendance(data,c.date,c.attendance||[],profile,uid,now);
      const collections=c.collections||[];
      ensure(collections.length<=100,'Limite de 100 points par journée.');
      const collectionKeys=collections.map(row=>`${row.employeeId}:${row.managerId||profile.id}`);
      ensure(new Set(collectionKeys).size===collections.length,'Une serveuse apparaît plusieurs fois pour le même gérant dans le point de la journée.');
      for(const row of collections){
        const managerId=row.managerId||profile.id;
        ensure(profile.role==='admin'||managerId===profile.id,'Ce point appartient à un autre compte gérant.');
        const employeeSheets=data.sheets.filter(s=>s.date===c.date&&s.employeeId===row.employeeId&&s.managerId===managerId&&s.status==='validated'&&s.collectionStatus==='pending').sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));ensure(employeeSheets.length>0,'Aucune prise de marchandise en attente pour cette serveuse.');
        const s=employeeSheets[0];
        for(const key of ['cash','momo','expense'] as const)integer(row[key],key);
        ensure(!row.expense||row.expenseNote.trim().length>=3,'Justifiez les dépenses.');
        ensure(row.clientCredits.length<=20,'Limite de 20 clients par fiche.');
        for(const client of row.clientCredits){integer(client.amount,'Dette client');ensure(client.amount>0&&client.client.trim().length>=2&&client.client.length<=150&&client.contact.length<=80,'Identifiez chaque client à crédit et son montant dû.');}
        const credit=row.clientCredits.reduce((sum,client)=>sum+client.amount,0);integer(credit,'Crédits clients');
        ensure(!credit||data.settings.creditAllowed,'Les ventes à crédit sont désactivées.');if(credit)checkDebtLimit(data,s.employeeId,credit,'credit');
        const merchandiseValue=employeeSheets.reduce((sum,item)=>sum+(item.merchandiseValue||0),0);
        const shortage=merchandiseValue-row.cash-row.momo-row.expense-credit;ensure(shortage>=0,'Le total déclaré dépasse la marchandise prise. Corrigez les montants avant validation.');
        Object.assign(s,{cash:row.cash,momo:row.momo,expense:row.expense,expenseNote:row.expenseNote.trim(),credit,clientCredits:row.clientCredits.map(client=>({...client,client:client.client.trim(),contact:client.contact.trim()})),client:row.clientCredits.map(c=>`${c.client.trim()}${c.contact.trim()?` · ${c.contact.trim()}`:''}`).join(' ; '),shortage});
        for(const item of employeeSheets){item.collectionStatus='recorded';item.collectionSheetId=s.id;}
        if(shortage)data.debts.push({id:uid(),employeeId:s.employeeId,date:c.date,kind:'shortage',amount:shortage,balance:shortage,sheetId:s.id,note:`Manquant de la fiche du ${c.date}`});
        for(const client of row.clientCredits)data.debts.push({id:uid(),employeeId:s.employeeId,date:c.date,kind:'credit',amount:client.amount,balance:client.amount,sheetId:s.id,note:`${client.client}${client.contact?` · ${client.contact}`:''}`});
        data.managerLedger.push({id:uid(),managerId:s.managerId!,date:c.date,kind:'collection',merchandiseDelta:0,cashDelta:s.cash,momoDelta:s.momo,employeeDebt:shortage+credit,note:`Point de la journée · ${employeeOf(data,s.employeeId).name}`,sheetId:s.id});
      }
      ensure(!activeSheets(data,c.date).some(s=>s.collectionStatus==='pending'&&(profile.role==='admin'||s.managerId===profile.id)),'Renseignez le point de chaque serveuse avant de clôturer la journée.');
      // Each manager can save their point; the last completed account closes the day.
      if(activeSheets(data,c.date).some(s=>s.collectionStatus==='pending')){ensure(!c.productTotals,'Attendez les points des autres gérants avant de valider le rapport produits.');detail=`${c.date} · point du gérant enregistré`;break;}
      const sheets = activeSheets(data, c.date); ensure(controlled||sheets.length > 0, 'Aucune fiche à clôturer.');
      const groups=new Map<string,Sheet[]>();
      for(const sheet of sheets){const key=sheet.collectionSheetId||sheet.id;const group=groups.get(key)||[];group.push(sheet);groups.set(key,group);}
      ensure([...groups.values()].every(group=>group.reduce((sum,s)=>sum+shortageValue(s)-s.shortage,0)===0),'Un écart reste à expliquer.');
      let productTotals: DailyProductTotal[] | undefined;
      if (data.dailyProductReportVersion === 1 && c.productTotals) {
        ensure(new Set(c.productTotals.map(line => line.productId)).size === c.productTotals.length, 'Un produit apparaît plusieurs fois dans le rapport journalier.');
        for (const line of c.productTotals) { integer(line.sold, 'Quantité totale vendue', 100000); integer(line.casesSold, 'Casiers vendus', 100000); }
        const report = prepareDailyProductTotals(data, sheets, c.productTotals);
        ensure(!report.error, report.error);
        productTotals = report.rows;
      }
      const weekday = new Date(`${c.date}T12:00:00Z`).getUTCDay();
      const missing = data.employees.filter(e => e.hiredOn <= c.date && (!e.departedOn || e.departedOn > c.date) && e.restDay !== weekday && !sheets.some(s => s.employeeId === e.id));
      ensure(controlled||missing.length === 0 || c.note.trim().length >= 5, 'Expliquez les absences dans le rappel avant de clôturer.');
      data.closures.push({ id: uid(), date: c.date, closedAt: now, note: c.note, productTotals }); detail = c.date; break;
    }
    case 'settings.update': {
      const s = command.payload; ensure(s.barName.trim() && s.location.trim(), 'Nom du bar et localisation obligatoires.');
      integer(s.shortageAlert, 'Seuil de manquant'); integer(s.debtLimit, 'Plafond des dettes'); integer(s.advanceLimit, 'Plafond des avances'); integer(s.deductionCap, 'Retenue maximale', 100);
      if(modern)integer(s.paymentDelayDays??5,'Délai de paiement',90);
      data.settings = s; detail = 'Paramètres de l’établissement'; break;
    }
    case 'profile.role': throw new Error('La gestion des comptes nécessite une connexion en ligne.');
    case 'manager.allocate': {
      const c=command.payload;integer(c.sobebra,'Sobebra');integer(c.other,'Autres produits');integer(c.expected,'Solde attendu');dateValid(c.date);ensure(c.note.trim().length>=5,'Expliquez la répartition du solde.');const b=managerFamilyBalance(data,c.managerId);ensure(b.pendingCount===0,'Terminez les prises en attente avant de répartir le solde.');ensure(b.merchandise===c.expected&&c.sobebra+c.other===b.unallocated,'Le solde a changé ou la répartition ne correspond pas au montant non classé.');data.managerLedger.push({id:c.id,managerId:c.managerId,date:c.date,kind:'family_allocation',merchandiseDelta:0,sobebraDelta:c.sobebra,otherDelta:c.other,cashDelta:0,momoDelta:0,employeeDebt:0,note:c.note});detail=c.note;break;
    }
    case 'stock.loss': {
      const c = command.payload; dateValid(c.date); integer(c.quantity, 'Quantité');
      ensure(data.lossVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
      ensure(c.quantity > 0, 'Indiquez la quantité cassée ou perdue (au moins 1).');
      ensure(c.reason === 'casse' || c.reason === 'fuite', 'Choisissez le motif : casse ou fuite.');
      ensure(c.source === 'reserve' || c.source === 'counter', 'Indiquez où la perte a eu lieu : réserve ou comptoir.');
      ensure(c.note.trim().length <= 500, 'La précision ne doit pas dépasser 500 caractères.');
      ensure(!data.closures.some(x => x.date === c.date), 'Cette journée est déjà clôturée : la casse ou la fuite ne peut plus y être déclarée.');
      ensure(!data.movements.some(m => m.id === c.id), 'Cette déclaration de casse ou fuite existe déjà.');
      const product = productOf(data, c.productId);
      ensure(data.reserveVersion === 1 && product.reserveStock != null, `Comptez d’abord la réserve de ${product.name} dans Stock & inventaire : la répartition réserve / comptoir doit être connue avant de déclarer une perte.`);
      const reserve = product.reserveStock;
      const counter = product.stock - reserve;
      const note = c.note.trim();
      const label = `${c.reason === 'casse' ? 'Casse' : 'Fuite'} ${c.source === 'reserve' ? 'en réserve' : 'au comptoir'}${note ? ` · ${note}` : ''}`;
      const costAmount = c.quantity * product.cost;
      const saleAmount = custodyValue(product, c.quantity);
      integer(costAmount, 'Valeur d’achat', 1_000_000_000_000); integer(saleAmount, 'Valeur de vente', 1_000_000_000_000);
      if (c.source === 'reserve') {
        ensure(profile.role === 'admin', 'Seul l’administrateur peut déclarer une casse ou une fuite en réserve. Au comptoir, déclarez la perte sur votre compte gérant.');
        ensure(c.quantity <= reserve, `Quantité supérieure à la réserve disponible de ${product.name} (${reserve}). Vérifiez le comptage de la réserve.`);
      } else {
        const managerId = profile.role === 'manager' ? profile.id : c.managerId;
        ensure(managerId, 'Sélectionnez le gérant dont le comptoir a subi la perte.');
        ensure(profile.role === 'admin' || managerId === profile.id, 'Un gérant ne peut déclarer une perte que sur son propre comptoir.');
        ensure(!data.dailyManagerPoints?.some(p => p.managerId === managerId && p.date === c.date), 'Le point de ce gérant est déjà validé pour cette journée : la perte ne peut plus y être déclarée.');
        ensure(c.quantity <= counter - consignedQuantity(data, product.id), `Quantité supérieure au stock du comptoir disponible pour ${product.name} (${counter - consignedQuantity(data, product.id)}, hors boissons consignées). Vérifiez la source de la perte.`);
        const balance = managerFamilyBalance(data, managerId);
        const familyBalance = product.family === 'sobebra' ? balance.sobebra : balance.other;
        ensure(saleAmount <= familyBalance, 'La valeur de la perte dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez les remises et le point de la journée.');
        data.managerLedger.push({ id: uid(), managerId, date: c.date, kind: 'loss', merchandiseDelta: -saleAmount,
          sobebraDelta: product.family === 'sobebra' ? -saleAmount : 0, otherDelta: product.family === 'sobebra' ? 0 : -saleAmount,
          cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: label,
          lines: [{ productId: product.id, quantity: c.quantity, price: product.price, priceQuantity: product.priceQuantity ?? 1, stockUnit: 'bottle', pack: product.pack, casePrice: product.casePrice, amount: saleAmount }] });
      }
      product.stock -= c.quantity;
      data.movements.push({ id: c.id, date: c.date, productId: product.id, quantity: -c.quantity, type: 'loss', note: label, recordedAt: now,
        lossReason: c.reason, lossSource: c.source, managerId: c.source === 'counter' ? (profile.role === 'manager' ? profile.id : c.managerId) : undefined,
        costAmount, saleAmount, createdBy: profile.id,
        // Gérant : effets provisoires immédiats, en attente d'approbation.
        // Administrateur : il constate lui-même, approuvée d'emblée.
        ...(data.approvalVersion === 1 ? (profile.role === 'manager'
          ? { approvalStatus: 'pending' as const }
          : { approvalStatus: 'approved' as const, decidedBy: profile.id, decidedAt: now }) : {}) });
      detail = `${product.name} · ${label} · −${c.quantity}${data.approvalVersion === 1 && profile.role === 'manager' ? ' · en attente d’approbation' : ''}`; break;
    }
    case 'consignment.create': case 'consignment.withdraw': case 'consignment.cancel': {
      detail = applyConsignmentCommand(data, command, profile, uid, now); break;
    }
    case 'stock.loss.decide': {
      detail = applyLossDecision(data, command, profile, uid, now); break;
    }
    case 'consignment.decide': {
      detail = applyConsignmentDecision(data, command, profile, uid, now); break;
    }
    case 'stock.reserve': {
      ensure(data.reserveVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
      const p = command.payload; dateValid(p.date); integer(p.actual, 'Réserve');
      const product = productOf(data, p.productId);
      ensure(p.note.trim().length >= 3 && p.actual <= product.stock - consignedQuantity(data, product.id), 'La réserve comptée doit être comprise entre zéro et le stock du bar hors boissons consignées au comptoir. Indiquez un motif.');
      product.reserveStock = p.actual; detail = `${product.name} · réserve comptée : ${p.actual}`; break;
    }
    case 'manager.entrust': {
      const p = command.payload; dateValid(p.date); ensure(p.lines.length > 0 && new Set(p.lines.map(l => l.productId)).size === p.lines.length, 'Ajoutez des produits distincts.');
      ensure(p.managerId && p.note.trim().length >= 3, 'Indiquez un gérant et une référence.');
      ensure(receiptDay(data,p.date)||!data.closures.some(c => c.date === p.date), 'Journée déjà clôturée.');
      if(modern){const lines=p.lines.map(l=>{const product=productOf(data,l.productId);integer(l.quantity,'Quantité');ensure(l.quantity>0&&l.quantity<=product.stock,'Quantité nulle ou stock insuffisant.');if(data.reserveVersion===1){ensure(product.reserveStock!=null,`Comptez d’abord la réserve de ${product.name} dans Stock & inventaire.`);ensure(l.quantity<=product.reserveStock,`Réserve insuffisante : ${product.name}.`);product.reserveStock-=l.quantity;}return {...l,price:product.price,priceQuantity:product.priceQuantity??1,stockUnit:'bottle' as const,pack:product.pack,casePrice:product.casePrice,amount:custodyValue(product,l.quantity)};});const total=lines.reduce((s,l)=>s+l.amount,0);integer(total,'Valeur confiée');const sobebraDelta=lines.filter(l=>productOf(data,l.productId).family==='sobebra').reduce((n,l)=>n+l.amount,0);data.managerLedger.push({id:p.id,managerId:p.managerId,date:p.date,kind:'entrust',merchandiseDelta:total,sobebraDelta,otherDelta:total-sobebraDelta,cashDelta:0,momoDelta:0,employeeDebt:0,note:p.note,lines,reserveTracked:data.reserveVersion===1});detail=p.note;break;}
      const lines = p.lines.map(l => { const product = productOf(data, l.productId); integer(l.quantity, 'Casiers', 100000); ensure(l.quantity > 0, 'Quantité supérieure à zéro requise.');
        const quantity = l.quantity * (product.stockUnit === 'case' ? 1 : product.pack);
        ensure(quantity <= product.stock, `Stock insuffisant : ${product.name}.`); product.stock -= quantity;
        data.movements.push({ id: uid(), date: p.date, productId: product.id, quantity: -quantity, type: 'issue', note: `Confié au gérant · ${p.note}` });
        return { productId: product.id, quantity: l.quantity, price: product.price * (product.stockUnit === 'case' ? 1 : product.pack), stockUnit: 'case' as const }; });
      const total = lines.reduce((s, l) => s + l.quantity * l.price, 0); integer(total, 'Valeur confiée');
       const sobebraDelta=lines.filter(l=>productOf(data,l.productId).family==='sobebra').reduce((n,l)=>n+l.quantity*l.price,0);data.managerLedger ||= []; data.managerLedger.push({ id: p.id, managerId: p.managerId, date: p.date, kind: 'entrust', merchandiseDelta: total, sobebraDelta, otherDelta:total-sobebraDelta,cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: p.note, lines }); detail = p.note; break;
    }
    case 'manager.deposit': {
      const p = command.payload; dateValid(p.date); integer(p.amount, 'Dépôt'); ensure(p.amount > 0 && p.note.trim().length >= 3, 'Indiquez un montant et une référence.'); ensure(p.method === 'cash' || p.method === 'momo', 'Choisissez le mode du dépôt.');
      const managerId = profile.role === 'manager' ? profile.id : p.managerId; const b = managerBalance(data, managerId);
      ensure(!data.sheets.some(s=>s.managerId===managerId&&s.date<=p.date&&s.status==='validated'&&s.entrySource==='daily_receipt'&&!data.dailyManagerPoints?.some(point=>point.managerId===managerId&&point.date===s.date)),'Validez le point et la répartition des familles avant le dépôt au promoteur.');
      ensure(p.amount <= b[p.method], 'Le dépôt dépasse les fonds de ce mode de paiement enregistrés au comptoir.');
      data.managerLedger ||= []; data.managerLedger.push({ id: p.id, managerId, date: p.date, kind: 'deposit', merchandiseDelta: 0, cashDelta: p.method === 'cash' ? -p.amount : 0, momoDelta: p.method === 'momo' ? -p.amount : 0, employeeDebt: 0, note: p.note }); detail = p.note; break;
    }
    case 'manager.inventory': {
      const p = command.payload; dateValid(p.date); integer(p.actual, 'Valeur comptée'); ensure(p.note.trim().length >= 3, 'Expliquez le comptage.');
      const managerId = profile.role === 'manager' ? profile.id : p.managerId; const expected = managerBalance(data, managerId).merchandise;
      if (p.chargeShortage) {
        // Validation administrateur : le compté devient le stock témoin du
        // comptoir. Le théorique est déjà net des ventes du point (cash,
        // Momo, manquants quotidiens et dettes serveuses déjà enregistrés)
        // et des casses/fuites déclarées : seul l'écart nouveau, inexpliqué,
        // sur le comptoir est imputé, jamais la réserve du promoteur.
        ensure(profile.role === 'admin', 'Seul l’administrateur peut valider l’inventaire du comptoir et imputer un manquant au gérant.');
        ensure(data.inventoryCycleVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
        integer(p.actualSobebra ?? -1, 'Valeur Sobebra comptée'); integer(p.actualOther ?? -1, 'Valeur autres produits comptée');
        ensure((p.actualSobebra || 0) + (p.actualOther || 0) === p.actual, 'La valeur comptée doit égaler Sobebra + autres produits.');
        const fam = managerFamilyBalance(data, managerId);
        ensure(fam.unallocated === 0, 'Répartissez d’abord le solde non classé entre Sobebra et autres produits.');
        ensure(!data.managerInventories?.some(i => i.id === p.id), 'Inventaire déjà enregistré.');
        if (p.employeeId) employeeOf(data, p.employeeId);
        const gapSobebra = (p.actualSobebra || 0) - fam.sobebra;
        const gapOther = (p.actualOther || 0) - fam.other;
        const shortage = Math.max(0, -gapSobebra) + Math.max(0, -gapOther);
        const surplus = Math.max(0, gapSobebra) + Math.max(0, gapOther);
        let debtId: string | undefined;
        if (shortage > 0) {
          debtId = uid();
          data.debts.push({ id: debtId, employeeId: p.employeeId || '', managerId, managerInventoryId: p.id, date: p.date,
            kind: 'shortage', amount: shortage, balance: shortage,
            note: `Manquant d’inventaire du comptoir · ${p.note}` });
        }
        data.managerLedger ||= [];
        data.managerLedger.push({ id: uid(), managerId, date: p.date, kind: 'inventory_adjustment',
          merchandiseDelta: gapSobebra + gapOther, sobebraDelta: gapSobebra, otherDelta: gapOther,
          cashDelta: 0, momoDelta: 0, employeeDebt: shortage,
          note: `Inventaire du comptoir validé · théorique ${expected} · compté ${p.actual}` +
            (shortage ? ` · manquant nouveau ${shortage} imputé au gérant` : '') +
            (surplus ? ` · surplus ${surplus} signalé, sans crédit` : '') + ` · ${p.note}` });
        data.managerInventories ||= [];
        data.managerInventories.push({ id: p.id, managerId, date: p.date, expected, actual: p.actual,
          gap: p.actual - expected, note: p.note, expectedSobebra: fam.sobebra, expectedOther: fam.other,
          actualSobebra: p.actualSobebra, actualOther: p.actualOther, shortage, surplus, debtId,
          employeeId: p.employeeId, validated: true });
        detail = p.note; break;
      }
      data.managerInventories ||= []; data.managerInventories.push({ id: p.id, managerId, date: p.date, expected, actual: p.actual, gap: p.actual - expected, note: p.note }); detail = p.note; break;
    }
    case 'manager.reverse': {
      const entry = (data.managerLedger || []).find(e => e.id === command.payload.id); ensure(entry && ['entrust', 'deposit'].includes(entry.kind), 'Seules les remises et dépôts peuvent être annulés ici.');
      ensure(command.payload.reason.trim().length >= 5 && !(data.managerLedger || []).some(e => e.reversalOf === entry.id), 'Motif obligatoire ou opération déjà annulée.');
      ensure(!data.closures.some(c => c.date === entry.date), 'La journée de cette opération est clôturée.');
      const b = managerBalance(data, entry.managerId); ensure(b.merchandise >= entry.merchandiseDelta, 'Marchandise déjà consommée : régularisation nécessaire.');
      if (entry.kind === 'entrust'&&!modern) for (const l of entry.lines || []) { const product = productOf(data, l.productId); const q = l.quantity * (product.stockUnit === 'case' ? 1 : product.pack); product.stock += q; data.movements.push({ id: uid(), date: today(), productId: product.id, quantity: q, type: 'reversal', note: command.payload.reason }); }
      if (entry.kind === 'entrust' && entry.reserveTracked) for (const line of entry.lines || []) {
        const product = productOf(data, line.productId);
        ensure(product.reserveStock != null && product.reserveStock + line.quantity <= product.stock, 'Les produits ne sont plus disponibles au comptoir pour annuler cette remise. Vérifiez le comptage.');
        product.reserveStock += line.quantity;
      }
      data.managerLedger!.push({ ...entry, id: uid(), date: today(), kind: 'reversal', merchandiseDelta: -entry.merchandiseDelta,sobebraDelta:-(entry.sobebraDelta||0),otherDelta:-(entry.otherDelta||0),cashDelta: -entry.cashDelta, momoDelta: -entry.momoDelta, employeeDebt: 0, reversalOf: entry.id, note: command.payload.reason }); detail = command.payload.reason; break;
    }
  }
  reconcileReserve();
  data.audit.unshift({ id: uid(), date: now, actor: profile.name, action: command.type, detail });
  captureOperation(source,data,command,profile,now,generatedIds,options?.replay);
  return data;
}

type ConsignmentCommand = Extract<Command, { type: 'consignment.create' | 'consignment.withdraw' | 'consignment.cancel' }>;

/**
 * Boissons consignées (voir le modèle dans src/lib/consignments.ts).
 * Le stock physique total ne bouge pas à la consignation : les bouteilles
 * sont mises de côté au comptoir, identifiées « consignées », et sortent du
 * disponible à la vente. Il baisse au retrait. L'argent payé entre dans le
 * point du jour (cash/Momo de la serveuse) ; la valeur sort de la
 * responsabilité du gérant par une écriture « consignment » sans cash, au
 * moment où elle est payée (consignation payée, ou retrait d'une
 * consignation à payer). La validation du point retranche cette valeur de
 * sa déduction de marchandise : jamais de double compte, jamais une vente
 * de produit, jamais un débit serveuse ou gérant.
 */
function applyConsignmentCommand(data: Data, command: ConsignmentCommand, profile: Profile, uid: () => string, now: string): string {
  ensure(data.consignmentVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
  data.consignments ||= [];
  const familyBalanceOf = (managerId: string, family: string) => {
    const balance = managerFamilyBalance(data, managerId);
    return family === 'sobebra' ? balance.sobebra : balance.other;
  };
  const ledgerExit = (managerId: string, date: string, product: ReturnType<typeof productOf>, quantity: number,
    amount: number, note: string) => {
    data.managerLedger.push({ id: uid(), managerId, date, kind: 'consignment', merchandiseDelta: -amount,
      sobebraDelta: product.family === 'sobebra' ? -amount : 0,
      otherDelta: product.family === 'sobebra' ? 0 : -amount,
      cashDelta: 0, momoDelta: 0, employeeDebt: 0, note,
      lines: [{ productId: product.id, quantity, price: product.price, priceQuantity: product.priceQuantity ?? 1,
        stockUnit: 'bottle', pack: product.pack, casePrice: product.casePrice, amount }] });
  };
  const checkMoneyCanEnterPoint = (employeeId: string, date: string, managerId: string) => {
    ensure(!data.dailyManagerPoints?.some(p => p.managerId === managerId && p.date === date),
      'Le point de ce gérant est déjà validé pour cette journée : l’argent de cette consignation ne peut plus y entrer. Enregistrez-la à la prochaine journée de service.');
    ensure(!data.sheets.some(s => s.employeeId === employeeId && s.date === date && s.status === 'validated' && s.entrySource === 'daily_receipt'),
      'Le point de cette serveuse est déjà enregistré pour cette journée : son cash et son Momo ne peuvent plus recevoir l’argent de cette consignation. Corrigez d’abord son point, ou choisissez la serveuse qui encaisse réellement.');
  };
  if (command.type === 'consignment.create') {
    const c = command.payload; dateValid(c.date); integer(c.quantity, 'Quantité');
    ensure(c.quantity > 0, 'Indiquez la quantité consignée (au moins 1).');
    const clientName = c.clientName.trim();
    ensure(Array.from(clientName).length >= 2 && Array.from(clientName).length <= 150,
      'Indiquez le nom du client qui laisse ses boissons consignées (2 à 150 caractères).');
    ensure(typeof c.paid === 'boolean', 'Indiquez si le client a déjà payé ou paiera au retrait.');
    const note = (c.note || '').trim();
    ensure(note.length <= 500, 'La précision ne doit pas dépasser 500 caractères.');
    ensure(!data.closures.some(x => x.date === c.date),
      'Cette journée est déjà clôturée : la consignation ne peut plus y être déclarée.');
    ensure(!consignmentsOf(data).some(x => x.id === c.id), 'Cette consignation existe déjà.');
    const product = productOf(data, c.productId);
    const employee = employeeOf(data, c.employeeId);
    ensure(employedOn(employee, c.date), 'Cette serveuse n’est pas en service à cette date.');
    ensure(data.reserveVersion === 1 && product.reserveStock != null,
      `Comptez d’abord la réserve de ${product.name} dans Stock & inventaire : la répartition réserve / comptoir doit être connue avant de consigner.`);
    const managerId = profile.role === 'manager' ? profile.id : c.managerId;
    ensure(managerId, 'Sélectionnez le gérant dont le comptoir garde les boissons consignées.');
    ensure(profile.role === 'admin' || managerId === profile.id,
      'Un gérant ne peut consigner que sur son propre comptoir.');
    // L'argent payé entre dans le point du compte connecté : la sortie de
    // responsabilité doit porter sur ce même compte, sinon double compte.
    ensure(!c.paid || managerId === profile.id,
      'Consignation déjà payée : connectez-vous avec le compte du gérant qui encaisse, pour que l’argent entre dans son point du jour.');
    const counterAvailable = product.stock - product.reserveStock - consignedQuantity(data, product.id);
    ensure(c.quantity <= counterAvailable,
      `Quantité supérieure au stock du comptoir disponible pour ${product.name} (${counterAvailable}, hors réserve et hors boissons déjà consignées). Confiez d’abord des casiers au comptoir.`);
    const amount = custodyValue(product, c.quantity);
    integer(amount, 'Valeur consignée', 1_000_000_000_000);
    // La valeur consignée est réservée dans la responsabilité du gérant :
    // payée, elle en sort tout de suite ; à payer, elle y reste mais ne peut
    // pas être promise deux fois (pool à payer déjà en attente déduit).
    const pendingUnpaid = pendingConsignments(data, managerId)
      .filter(x => !x.paid && x.family === (product.family === 'sobebra' ? 'sobebra' : 'other'))
      .reduce((sum, x) => sum + x.amount, 0);
    ensure(amount + pendingUnpaid <= familyBalanceOf(managerId, product.family || 'other'),
      'La valeur consignée dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez les remises et le point de la journée.');
    if (c.paid) checkMoneyCanEnterPoint(employee.id, c.date, managerId);
    data.consignments.push({ id: c.id, productId: product.id, quantity: c.quantity, clientName,
      employeeId: employee.id, managerId, date: c.date, createdAt: now, paid: c.paid, amount,
      family: product.family === 'sobebra' ? 'sobebra' : 'other', price: product.price,
      priceQuantity: product.priceQuantity ?? 1, pack: product.pack, casePrice: product.casePrice,
      status: 'pending', note: note || undefined, createdBy: profile.id,
      ...(data.approvalVersion === 1 ? (profile.role === 'manager'
        ? { approvalStatus: 'pending' as const }
        : { approvalStatus: 'approved' as const, decidedBy: profile.id, decidedAt: now }) : {}) });
    if (c.paid) ledgerExit(managerId, c.date, product, c.quantity, amount,
      `Boissons consignées déjà payées · ${clientName} · servie par ${employee.name}${note ? ` · ${note}` : ''}`);
    return `${product.name} · ${c.quantity} consignée(s) pour ${clientName} · ${c.paid ? 'déjà payée' : 'à payer au retrait'} · serveuse ${employee.name}${data.approvalVersion === 1 && profile.role === 'manager' ? ' · en attente d’approbation' : ''}`;
  }
  const consignment = consignmentsOf(data).find(x => x.id === command.payload.id);
  ensure(consignment, 'Consignation introuvable.');
  const product = productOf(data, consignment.productId);
  if (command.type === 'consignment.withdraw') {
    const c = command.payload; dateValid(c.date);
    ensure(c.date >= consignment.date, 'Le retrait ne peut pas être antérieur à la consignation.');
    ensure(consignment.status !== 'withdrawn',
      `Ces boissons ont déjà été retirées : ${withdrawalMention(consignment, data.employees)}. Un second retrait est impossible.`);
    ensure(!approvalRejected(consignment),
      `Cette consignation a été rejetée par l’administrateur${consignment.decisionReason ? ` : ${consignment.decisionReason}` : ''}. Elle ne peut pas être retirée : les bouteilles sont revenues au stock disponible du comptoir.`);
    ensure(consignment.status !== 'cancelled',
      'Cette consignation a été annulée : elle ne peut plus être retirée. Enregistrez une nouvelle consignation si le client laisse d’autres boissons.');
    ensure(!approvalPending(consignment),
      'Cette consignation est en attente d’approbation de l’administrateur : le retrait sera possible après son approbation.');
    ensure(profile.role === 'admin' || consignment.managerId === profile.id,
      'Cette consignation appartient au compte d’un autre gérant : le retrait se fait sur son comptoir.');
    ensure(!data.closures.some(x => x.date === c.date),
      'Cette journée est déjà clôturée : le retrait ne peut plus y être déclaré.');
    const employee = employeeOf(data, c.employeeId);
    ensure(employedOn(employee, c.date), 'Cette serveuse n’est pas en service à cette date.');
    if (!consignment.paid) {
      // Le client paie au retrait : l'argent entre dans le point du jour du
      // compte qui gardait les bouteilles, et la valeur sort alors de sa
      // responsabilité. Même compte connecté, sinon double compte.
      ensure(consignment.managerId === profile.id,
        'Consignation à payer : connectez-vous avec le compte du gérant qui gardait les boissons, pour que l’argent entre dans son point du jour.');
      checkMoneyCanEnterPoint(employee.id, c.date, consignment.managerId);
      ensure(consignment.amount <= familyBalanceOf(consignment.managerId, consignment.family),
        'La valeur à payer dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez le dernier inventaire du comptoir avant le retrait.');
    }
    ensure(product.stock >= consignment.quantity,
      `Stock physique insuffisant pour retirer ces boissons (${product.stock} présent). Vérifiez le comptage du stock.`);
    consignment.status = 'withdrawn';
    consignment.withdrawnOn = c.date; consignment.withdrawnAt = now;
    consignment.withdrawnByEmployeeId = employee.id; consignment.withdrawnBy = profile.id;
    product.stock -= consignment.quantity;
    data.movements.push({ id: uid(), date: c.date, productId: product.id, quantity: -consignment.quantity,
      type: 'consignment', recordedAt: now, managerId: consignment.managerId, consignmentId: consignment.id,
      saleAmount: consignment.amount, createdBy: profile.id,
      note: `Retrait de boissons consignées · ${consignment.clientName} · servie par ${employee.name}` });
    if (!consignment.paid) ledgerExit(consignment.managerId, c.date, product, consignment.quantity, consignment.amount,
      `Retrait de boissons consignées payé au retrait · ${consignment.clientName} · servie par ${employee.name}`);
    return `${product.name} · ${consignment.quantity} retirée(s) par ${consignment.clientName} · servie par ${employee.name}${consignment.paid ? ' · déjà payée, aucun argent au retrait' : ` · ${consignment.amount} FCFA payés au retrait`}`;
  }
  // Annulation d'une consignation en attente, uniquement à payer : les
  // bouteilles reviennent au disponible, sans argent ni écriture. Déjà
  // payée, l'argent est dans le point du jour : seul le retrait (ou une
  // correction dans les 5 heures) peut solder la consignation.
  const c = command.payload; dateValid(c.date);
  ensure(c.date >= consignment.date, 'L’annulation ne peut pas être antérieure à la consignation.');
  ensure(c.reason.trim().length >= 3 && c.reason.trim().length <= 500,
    'Indiquez le motif de l’annulation (3 à 500 caractères).');
  ensure(profile.role === 'admin' || consignment.managerId === profile.id,
    'Cette consignation appartient au compte d’un autre gérant.');
  ensure(consignment.status === 'pending',
    consignment.status === 'withdrawn'
      ? `Ces boissons ont déjà été retirées : ${withdrawalMention(consignment, data.employees)}.`
      : 'Cette consignation est déjà annulée.');
  ensure(!consignment.paid,
    'Cette consignation est déjà payée : elle ne peut pas être annulée ici. Le client doit retirer ses boissons, ou corrigez la saisie dans les 5 heures.');
  consignment.status = 'cancelled';
  consignment.cancelledOn = c.date; consignment.cancelledAt = now;
  consignment.cancellationReason = c.reason.trim();
  return `${product.name} · consignation de ${consignment.clientName} annulée · ${c.reason.trim()}`;
}

type LossDecisionCommand = Extract<Command, { type: 'stock.loss.decide' }>;
type ConsignmentDecisionCommand = Extract<Command, { type: 'consignment.decide' }>;

/** Date locale du bar (Africa/Porto-Novo) d'un horodatage, stable en relecture. */
function localDateOf(now: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Porto-Novo',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

function decisionReason(command: LossDecisionCommand | ConsignmentDecisionCommand): string {
  const reason = (command.payload.reason || '').trim();
  ensure(command.payload.decision === 'approved' || command.payload.decision === 'rejected',
    'Choisissez : approuver ou rejeter.');
  if (command.payload.decision === 'rejected') {
    ensure(reason.length >= 3 && reason.length <= 500,
      'Indiquez le motif du rejet (3 à 500 caractères) : le gérant doit comprendre ce qui n’a pas été constaté.');
  }
  return reason;
}

/**
 * Écriture inverse d'une sortie de responsabilité (casse au comptoir ou
 * consignation déjà payée) : même nature, montant opposé, rattachée à
 * l'écriture d'origine, datée du jour d'origine pour ne laisser aucune
 * fausse trace dans les rapports de période. L'originale reste visible.
 */
function reverseLedgerExit(data: Data, kind: 'loss' | 'consignment', managerId: string, date: string,
  productId: string, quantity: number, amount: number, note: string, uid: () => string) {
  if (!amount) return;
  const reversed = new Set(data.managerLedger.map(e => e.reversalOf).filter(Boolean));
  const original = [...data.managerLedger].reverse().find(e => e.kind === kind
    && e.managerId === managerId && e.date === date && e.merchandiseDelta === -amount
    && !reversed.has(e.id)
    && (e.lines || []).some(l => l.productId === productId && l.quantity === quantity));
  ensure(original, 'Écriture du compte du gérant introuvable : vérifiez le compte avant de rejeter.');
  data.managerLedger.push({ id: uid(), managerId, date, kind,
    merchandiseDelta: amount, sobebraDelta: -(original.sobebraDelta || 0),
    otherDelta: -(original.otherDelta || 0), cashDelta: 0, momoDelta: 0, employeeDebt: 0,
    note, lines: original.lines ? structuredClone(original.lines) : undefined,
    reversalOf: original.id });
}

/**
 * Décision de l'administrateur sur une casse/fuite enregistrée par le gérant.
 * Approbation : changement de statut seul, aucun double effet. Rejet : stock
 * restauré à la source, écriture inverse au compte du gérant si perte au
 * comptoir, ligne conservée rejetée avec motif et exclue des totaux de
 * pertes et du vendu déduit d'inventaire.
 */
function applyLossDecision(data: Data, command: LossDecisionCommand, profile: Profile,
  uid: () => string, now: string): string {
  ensure(data.approvalVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
  ensure(profile.role === 'admin',
    'Seul l’administrateur peut approuver ou rejeter une casse ou une fuite, après constatation.');
  const reason = decisionReason(command);
  const movement = data.movements.find(m => m.id === command.payload.id && m.type === 'loss');
  ensure(movement, 'Casse ou fuite introuvable.');
  ensure(approvalPending(movement),
    approvalRejected(movement)
      ? 'Cette casse ou fuite a déjà été rejetée par l’administrateur.'
      : 'Cette casse ou fuite est déjà approuvée : aucune décision n’est en attente.');
  const product = productOf(data, movement.productId);
  const quantity = Math.abs(movement.quantity);
  const label = `${movement.lossReason === 'fuite' ? 'Fuite' : 'Casse'} ${movement.lossSource === 'reserve' ? 'en réserve' : 'au comptoir'}`;
  if (command.payload.decision === 'approved') {
    movement.approvalStatus = 'approved';
    movement.decidedBy = profile.id; movement.decidedAt = now; movement.decisionReason = undefined;
    return `${product.name} · ${label} · ${quantity} · approuvée par l’administrateur`;
  }
  // Rejet : annulation propre et complète des effets provisoires.
  if (movement.lossSource === 'counter' && movement.managerId) {
    reverseLedgerExit(data, 'loss', movement.managerId, movement.date, product.id, quantity,
      movement.saleAmount || 0,
      `Casse ou fuite rejetée par l’administrateur, valeur rendue au compte du gérant · ${reason}`, uid);
  }
  product.stock += quantity;
  if (movement.lossSource === 'reserve' && product.reserveStock != null) product.reserveStock += quantity;
  movement.approvalStatus = 'rejected';
  movement.decidedBy = profile.id; movement.decidedAt = now; movement.decisionReason = reason;
  return `${product.name} · ${label} · ${quantity} · rejetée par l’administrateur : stock restauré${movement.lossSource === 'counter' ? ', valeur rendue au compte du gérant' : ''} · ${reason}`;
}

/**
 * Décision de l'administrateur sur une consignation enregistrée par le
 * gérant. Approbation : statut seul, le retrait devient possible. Rejet :
 * seulement si pas encore retirée ; annulation avec motif ; déjà payée,
 * écriture inverse au compte du gérant et valeur retirée du point (exclue
 * par l'annulation), sauf si le point du jour de l'argent est déjà validé :
 * rejet refusé, corriger d'abord le point. À payer : simple annulation.
 */
function applyConsignmentDecision(data: Data, command: ConsignmentDecisionCommand, profile: Profile,
  uid: () => string, now: string): string {
  ensure(data.approvalVersion === 1, 'Actualisez l’application ou reconnectez-vous pour continuer.');
  ensure(profile.role === 'admin',
    'Seul l’administrateur peut approuver ou rejeter une consignation, après constatation.');
  const reason = decisionReason(command);
  const consignment = consignmentsOf(data).find(c => c.id === command.payload.id);
  ensure(consignment, 'Consignation introuvable.');
  ensure(approvalPending(consignment),
    approvalRejected(consignment)
      ? 'Cette consignation a déjà été rejetée par l’administrateur.'
      : 'Cette consignation est déjà approuvée : aucune décision n’est en attente.');
  const product = productOf(data, consignment.productId);
  if (command.payload.decision === 'approved') {
    ensure(consignment.status === 'pending',
      'Cette consignation a déjà été annulée : il n’y a plus rien à approuver.');
    consignment.approvalStatus = 'approved';
    consignment.decidedBy = profile.id; consignment.decidedAt = now; consignment.decisionReason = undefined;
    return `${product.name} · consignation de ${consignment.clientName} approuvée par l’administrateur : le retrait est possible`;
  }
  ensure(consignment.status === 'pending',
    consignment.status === 'withdrawn'
      ? `Ces boissons ont déjà été retirées : ${withdrawalMention(consignment, data.employees)}. Le rejet n’est plus possible.`
      : 'Cette consignation a déjà été annulée : il n’y a plus rien à rejeter.');
  if (consignment.paid) {
    ensure(!data.dailyManagerPoints?.some(p => p.managerId === consignment.managerId && p.date === consignment.date),
      'Le point du jour où cet argent a été encaissé est déjà validé : corrigez d’abord ce point, puis rejetez la consignation. Sinon, laissez-la approuvée et le client retirera ses boissons.');
    reverseLedgerExit(data, 'consignment', consignment.managerId, consignment.date, product.id,
      consignment.quantity, consignment.amount,
      `Consignation rejetée par l’administrateur, valeur rendue au compte du gérant · ${consignment.clientName} · ${reason}`, uid);
  }
  consignment.status = 'cancelled';
  consignment.cancelledOn = localDateOf(now); consignment.cancelledAt = now;
  consignment.cancellationReason = reason;
  consignment.approvalStatus = 'rejected';
  consignment.decidedBy = profile.id; consignment.decidedAt = now; consignment.decisionReason = reason;
  return `${product.name} · consignation de ${consignment.clientName} rejetée par l’administrateur : bouteilles revenues au stock disponible${consignment.paid ? ', valeur rendue au compte du gérant et retirée du point : remboursez le client ou retirez cet argent du point' : ''} · ${reason}`;
}
