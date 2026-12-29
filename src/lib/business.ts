import type { Data, Employee, InventoryLine, PayPeriod, Product, SaleLine } from '../types';
import { fcfa, shiftDate, today } from './format';
import { consignedQuantity } from './consignments';
import { approvalRejected } from './approvals';

export const familyLabels = { sobebra: 'Sobebra', other: 'Autres produits' };
export const familyOf = (p: Product) => p.family || 'other';
export function bottles(cases: number, loose: number, pack = 24) {
  if (![cases, loose, pack].every(Number.isSafeInteger) || cases < 0 || loose < 0 || pack < 1 || pack > 1000 || cases * pack + loose > 1_000_000_000) throw new Error('Quantités ou conditionnement invalides.');
  return cases * pack + loose;
}
export const quantityLabel = (p: Product, quantity = p.stock) => familyOf(p) === 'sobebra'
  ? `${Math.floor(quantity / p.pack)} casiers ${quantity % p.pack} bouteilles` : `${quantity} unités`;
// Store the whole price and its quantity, never a rounded unit price.
// Round only the final amount of a product line, using integer arithmetic.
export function pricedAmount(quantity: number, price: number, priceQuantity = 1): number {
  if (![quantity, price, priceQuantity].every(Number.isSafeInteger) || quantity < 0 || price < 0 || priceQuantity < 1 || priceQuantity > 1000) throw new Error('Prix ou quantité du tarif invalide.');
  const denominator = BigInt(priceQuantity);
  const amount = Number((BigInt(quantity) * BigInt(price) * 2n + denominator) / (denominator * 2n));
  if (!Number.isSafeInteger(amount)) throw new Error('La valeur calculée dépasse le maximum autorisé.');
  return amount;
}
export const priceLabel = (p: { price: number; priceQuantity?: number }) => `${fcfa(p.price)} pour ${p.priceQuantity ?? 1} ${(p.priceQuantity ?? 1) === 1 ? 'bouteille / unité' : 'bouteilles / unités'}`;
export const lineAmount = (l: Pick<SaleLine, 'amount' | 'sold' | 'price' | 'priceQuantity'>) => l.amount ?? pricedAmount(l.sold, l.price, l.priceQuantity);
export const stockValue = (p: Product, quantity = p.stock) => pricedAmount(quantity, p.price, p.priceQuantity);
export const saleAmount = (p: Product, sold: number, casesSold = 0) => casesSold * (p.casePrice || 0) + pricedAmount(sold - casesSold * p.pack, p.price, p.priceQuantity);
export const custodyValue = (p: Product, quantity: number) => familyOf(p) === 'sobebra'
  ? Math.floor(quantity / p.pack) * (p.casePrice || stockValue(p, p.pack)) + stockValue(p, quantity % p.pack) : stockValue(p, quantity);
export function inventoryPreview(data: Data, p: Product, counted: number): InventoryLine {
  const baseline = data.inventoryBaselines?.find(b => b.productId === p.id) || { quantity: p.stock, at: new Date().toISOString() };
  const supplies = data.movements.filter(m => m.productId === p.id && m.type === 'supply' && m.recordedAt && m.recordedAt > baseline.at).reduce((s, m) => s + m.quantity, 0);
  const losses = data.movements.filter(m => m.productId === p.id && m.type === 'loss' && !approvalRejected(m) && m.recordedAt && m.recordedAt > baseline.at).reduce((s, m) => s + Math.abs(m.quantity), 0);
  // Retraits de consignations : sorties physiques déjà payées (ou payées au
  // retrait), jamais des ventes ni des manquants. Les bouteilles consignées
  // encore présentes font partie du compté et sont identifiées à part.
  const consignmentWithdrawals = data.movements.filter(m => m.productId === p.id && m.type === 'consignment' && m.recordedAt && m.recordedAt > baseline.at).reduce((s, m) => s + Math.abs(m.quantity), 0);
  const consigned = consignedQuantity(data, p.id);
  const declared = data.sheets.filter(s => s.status === 'validated' && s.createdAt > baseline.at).reduce((n, s) => n + s.lines.filter(l => l.productId === p.id).reduce((v, l) => v + l.sold, 0), 0);
  const sold = baseline.quantity + supplies - losses - consignmentWithdrawals - counted;
  return { productId: p.id, opening: baseline.quantity, supplies, losses, consignmentWithdrawals, consigned, counted, sold, declared, gap: sold - declared, cost: p.cost, price: p.price, priceQuantity: p.priceQuantity ?? 1, openingAt: baseline.at };
}
export function monthBounds(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Mois invalide.');
  const start = `${month}-01`; const d = new Date(`${start}T12:00:00Z`);d.setUTCMonth(d.getUTCMonth() + 1);d.setUTCDate(0);
  return { start, end: d.toISOString().slice(0, 10) };
}
export function daysBetween(start: string, end: string) { return Math.max(0, Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) + 1); }
export function salaryForDays(salary: number, start: string, end: string, full: boolean, unpaid: number) {
  return Math.max(0, Math.min(salary, full ? salary - Math.ceil(salary * unpaid / 30) : Math.floor(salary * Math.max(0, daysBetween(start, end) - unpaid) / 30)));
}
export function newPayPeriod(data: Data, e: Employee, month: string, id: string): PayPeriod {
  const { start, end } = monthBounds(month);
  const startsOn = e.hiredOn > start ? e.hiredOn : start; const endsOn = e.departedOn && e.departedOn < end ? e.departedOn : end;
  if (startsOn > endsOn) throw new Error('Aucun jour de contrat dans ce mois.');
  const delayDays = e.paymentDelayDays ?? data.settings.paymentDelayDays ?? 5;
  return { id, employeeId: e.id, month, startsOn, endsOn, scheduledOn: shiftDate(endsOn, delayDays), delayDays, status: 'open', monthlySalary: e.salary, base: 0, bonus: 0, daysWorked: 0, unpaidDays: 0, suspensionDays: 0, deductions: 0, adjustments: 0, net: 0, reservations: [], adjustmentIds: [] };
}
export function calculatePeriod(data: Data, p: PayPeriod, bonus = 0): PayPeriod {
  let unpaidDays = 0, suspensionDays = 0, dailyAbsenceDays = 0;
  for (let day = p.startsOn; day <= p.endsOn; day = shiftDate(day, 1)) {
    const suspended = data.punishments?.some(u => u.employeeId === p.employeeId && u.status === 'validated' && u.kind === 'suspension' && u.startsOn! <= day && u.endsOn! >= day);
    const absent = data.absences?.some(a => a.employeeId === p.employeeId && a.startsOn <= day && a.endsOn >= day);
    const dailyAbsent = data.attendance?.some(a=>a.employeeId===p.employeeId&&a.date===day&&a.status==='absent');
    if (suspended) suspensionDays++; if (suspended || absent || dailyAbsent) unpaidDays++;
    if (dailyAbsent&&!suspended&&!absent) dailyAbsenceDays++;
  }
  const bounds = monthBounds(p.month);
  const dailyAbsenceAmount=dailyAbsenceDays*1000;
  const base = Math.max(0,salaryForDays(p.monthlySalary, p.startsOn, p.endsOn, p.startsOn === bounds.start && p.endsOn === bounds.end, unpaidDays-dailyAbsenceDays)-dailyAbsenceAmount);
  let remaining = Math.floor(base * data.settings.deductionCap / 100);
  const reservations = [...data.debts].filter(d => d.employeeId === p.employeeId && d.kind !== 'credit' && d.date <= p.endsOn && d.balance > 0).sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).flatMap(d => {
    const held = (data.payPeriods || []).flatMap(x => x.reservations).filter(r => r.debtId === d.id).reduce((s,r) => s + r.amount - r.repaidExternally - r.settled,0);
    const amount = Math.min(Math.max(0,d.balance-held),remaining);remaining -= amount;
    return amount ? [{ debtId:d.id,amount,repaidExternally:0,settled:0,kind:data.punishments?.some(u=>u.debtId===d.id)?'fine' as const:d.kind,note:d.note }] : [];
  });
  const used = new Set((data.payPeriods || []).flatMap(x => x.adjustmentIds));
  const adjustments = (data.payAdjustments || []).filter(a=>a.employeeId===p.employeeId && a.month<=p.month && !used.has(a.id));
  const deduction = reservations.reduce((s,r)=>s+r.amount,0), adjustment = adjustments.reduce((s,a)=>s+a.amount,0);
  return {...p,base,bonus,daysWorked:daysBetween(p.startsOn,p.endsOn)-unpaidDays,unpaidDays,suspensionDays,dailyAbsenceDays,dailyAbsenceAmount,reservations,deductions:deduction,adjustments:adjustment,net:Math.max(0,base+bonus-deduction+adjustment),adjustmentIds:adjustments.map(a=>a.id)};
}
export const effectiveNet = (data:Data,p:PayPeriod) => (data.payCorrections || []).filter(c=>c.periodId===p.id).at(-1)?.replacementAmount ?? p.net;
export const paidAmount = (data:Data,p:PayPeriod) => (data.salaryPayments || []).filter(s=>s.periodId===p.id).reduce((s,a)=>s+a.amount,0);
export const recoverableDebt=(data:Data,debtId:string)=>(data.payPeriods||[]).flatMap(p=>p.reservations).filter(r=>r.debtId===debtId).reduce((s,r)=>s+r.settled-(r.recoveredAfterPayment||0),0);
export function periodState(data:Data,p:PayPeriod) {
  if(p.status==='open') return p.endsOn>=today()?'En cours':'À clôturer';
  const paid=paidAmount(data,p);return paid>=effectiveNet(data,p)?'Payée':paid>0?'Partiellement payée':'À payer';
}
export function nextPayMonth(data:Data,employeeId:string,after:string) {
  const last=(data.payPeriods || []).filter(p=>p.employeeId===employeeId&&p.status==='closed').map(p=>p.month).concat(after).sort().at(-1)!;
  const d=new Date(`${last}-01T12:00:00Z`);d.setUTCMonth(d.getUTCMonth()+1);return d.toISOString().slice(0,7);
}
