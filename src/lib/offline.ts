import { applyCommand } from './domain';
import type { Command, Data, Debt, DebtReference, Profile, QueuedCommand } from '../types';

export const commandLabels: Record<Command['type'], string> = {
  'operation.edit': 'Modification dans les 5 heures', 'operation.delete': 'Suppression dans les 5 heures',
  'day.employee': 'Point individuel et présence', 'day.finalize': 'Validation Sobebra et autres produits',
  'employee.create': 'Ajout de personnel', 'employee.depart': 'Libération en cours de journée', 'employee.depart.approve': 'Approbation de libération', 'employee.depart.reject': 'Refus de libération', 'employee.salary': 'Salaire de base',
  'employee.approve': 'Approbation d’embauche', 'employee.reject': 'Refus d’embauche', 'attendance.correct': 'Correction de présence', 'manager.allocate': 'Répartition du solde de marchandise',
  'product.create': 'Ajout de produit', 'stock.supply': 'Approvisionnement', 'stock.inventory': 'Inventaire de la réserve', 'stock.reserve': 'Comptage de la réserve', 'stock.loss': 'Casse ou fuite',
  'sheet.create': 'Fiche journalière', 'sheet.issue': 'Produits pris par une serveuse', 'sheet.reverse': 'Correction de fiche', 'debt.create': 'Dette ou avance',
  'debt.settle': 'Remboursement', 'payroll.pay': 'Paiement de salaire', 'day.close': 'Point de la journée', 'day.products': 'Rapport quotidien des produits',
  'settings.update': 'Paramètres du bar', 'profile.role': 'Droits d’accès', 'manager.entrust': 'Marchandise confiée',
  'manager.deposit': 'Dépôt au promoteur', 'manager.inventory': 'Inventaire du comptoir', 'manager.reverse': 'Correction du compte',
  'product.update':'Modification de produit','inventory.record':'Comptage physique',
  'punishment.propose':'Proposition de punition','punishment.validate':'Validation de punition','punishment.cancel':'Annulation de punition',
  'employee.pay-delay':'Délai de paiement','absence.create':'Absence non rémunérée','payroll.open':'Ouverture de période',
  'payroll.close':'Validation de paie','payroll.payment':'Versement de salaire','payroll.correct':'Correction de bulletin',
  'stock.receipt.reverse':'Annulation de livraison','inventory.reverse':'Annulation de comptage',
  'consignment.create':'Boissons consignées','consignment.withdraw':'Retrait de boissons consignées','consignment.cancel':'Annulation de consignation',
  'stock.loss.decide':'Approbation d’une casse ou fuite','consignment.decide':'Approbation d’une consignation',
  'employee.delete':'Suppression définitive d’une serveuse','profile.delete':'Suppression définitive d’un compte',
};

const normalizedNote = (note: string) => note.trim().replace(/\s*·\s*$/u, '').replace(/\s+/gu, ' ');
function matchingDebts(data: Data, reference: Omit<DebtReference, 'index'>) {
  if(reference.punishmentId){const id=data.punishments?.find(p=>p.id===reference.punishmentId)?.debtId;return data.debts.filter(d=>d.id===id);}
  return data.debts.filter(d => d.sheetId === reference.sheetId && d.kind === reference.kind && d.amount === reference.amount && normalizedNote(d.note) === reference.note)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function referenceForDebt(data: Data, debt: Debt): DebtReference | undefined {
  if (!debt.sheetId) {const punishment=data.punishments?.find(p=>p.debtId===debt.id);return punishment?{sheetId:'',punishmentId:punishment.id,kind:debt.kind,amount:debt.amount,note:normalizedNote(debt.note),index:0}:undefined;}
  const reference = { sheetId: debt.sheetId, kind: debt.kind, amount: debt.amount, note: normalizedNote(debt.note) };
  return { ...reference, index: matchingDebts(data, reference).findIndex(d => d.id === debt.id) };
}

export function resolveCommand(item: QueuedCommand, data: Data): Command {
  if (item.serverCommand) return item.serverCommand;
  if (item.command.type !== 'debt.settle' || !item.debtReference) return item.command;
  const debt = matchingDebts(data, item.debtReference)[item.debtReference.index];
  if (!debt) throw new Error('La dette liée à cette fiche n’est pas disponible. Vérifiez les opérations précédentes.');
  return { ...item.command, payload: { ...item.command.payload, id: debt.id } };
}

export function applyLocalCommand(data: Data, item: QueuedCommand, profile: Profile): Data {
  if (item.command.type === 'profile.role' || item.command.type === 'profile.delete') return data;
  let sequence = 0;
  // Stable IDs let later offline operations refer to newly created debts after a reload.
  const command = item.command.type === 'debt.settle' && item.debtReference
    ? resolveCommand({ ...item, serverCommand: undefined }, data) : item.command;
  return applyCommand(data, command, profile, { uid: () => `local:${item.id}:${sequence++}`, now: item.createdAt });
}

export function projectPending(data: Data, items: QueuedCommand[], profile: Profile): { data: Data; blocked?: { id: string; error: string }; blockedItems: { id: string; error: string }[] } {
  let projected: Data = { ...data, pendingOperations: items.length };
  const blockedItems: { id: string; error: string }[] = [];
  // Une opération refusée est mise de côté, jamais appliquée : les actions
  // indépendantes continuent. Une action qui dépendait vraiment d'elle
  // échouera à son tour avec son propre message clair.
  for (const item of items) {
    if (item.error) { blockedItems.push({ id: item.id, error: item.error }); continue; }
    try { projected = applyLocalCommand(projected, item, profile); }
    catch (error) { blockedItems.push({ id: item.id, error: error instanceof Error ? error.message : 'Opération à vérifier.' }); }
  }
  return { data: projected, blocked: blockedItems[0], blockedItems };
}
