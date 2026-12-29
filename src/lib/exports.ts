import type { Data, Payroll, Sheet } from '../types';
import { receivedValue, summary } from './domain';
import { fcfa, dateLabel, monthLabel } from './format';
import { allLossesInRange, lossReasonLabels, lossSourceLabels } from './stock-display';
import { approvalText } from './approvals';
import { consignmentsForDay, withdrawalMention } from './consignments';
export { exportReport } from './report-export';
export { reportAggregates } from './reports';

export async function exportPayroll(data: Data, payroll: Payroll) {
  const { jsPDF } = await import('jspdf'); const { default: autoTable } = await import('jspdf-autotable'); const pdf = new jsPDF();
  const employee = data.employees.find(e => e.id === payroll.employeeId)!;
  pdf.setFontSize(22); pdf.setTextColor('#143d32'); pdf.text(data.settings.barName, 18, 25);
  pdf.setFontSize(12); pdf.text(`Relevé de salaire - ${monthLabel(payroll.month)}`, 18, 38); pdf.text(employee.name, 18, 48);
  if (data.pendingOperations) { pdf.setFontSize(9); pdf.text('Provisoire : opérations locales en attente de synchronisation.', 18, 54); }
  const rows: (string | number)[][] = [['Salaire de base', payroll.base], ['Prime', payroll.bonus], ...payroll.allocations.map(a => [data.debts.find(d => d.id === a.debtId)?.note || 'Retenue', -a.amount]), ['Net payé', payroll.net]];
  autoTable(pdf, { startY: 58, head: [['Désignation', 'Montant (FCFA)']], body: rows, headStyles: { fillColor: [20, 61, 50] } });
  pdf.setFontSize(10); pdf.text(`Paiement enregistré le ${dateLabel(payroll.paidOn)}.`, 18, 280);
  pdf.save(`salaire-${employee.name.replace(/\s+/g, '-')}-${payroll.month}.pdf`);
}
export function recap(data: Data, sheets: Sheet[], date: string) {
  const s = summary(sheets); const productReport = data.closures.find(closure => closure.date === date)?.productTotals || [];
  const productLines = productReport.length ? `\nQuantités totales vendues par boisson :\n${productReport.map(line => `• ${line.name} : ${line.sold} unité(s)${line.casesSold ? ` · ${line.casesSold} casier(s)` : ''} — ${fcfa(line.amount)}`).join('\n')}` : '';
  const losses = allLossesInRange(data, date, date);
  const lossLines = losses.length ? `\nCasses et fuites (sans débit serveuse ni gérant) :\n${losses.map(m => `• ${data.products.find(p => p.id === m.productId)?.name || 'Produit'} : ${Math.abs(m.quantity)} — ${m.lossReason ? lossReasonLabels[m.lossReason] : ''} ${m.lossSource ? `(${lossSourceLabels[m.lossSource].toLowerCase()})` : ''} — valeur de vente ${fcfa(m.saleAmount || 0)} — ${approvalText(m).toLowerCase()}${m.approvalStatus === 'rejected' ? ' (stock restauré, hors totaux)' : ''}`).join('\n')}` : '';
  const consignedDay = consignmentsForDay(data, date);
  const consignmentLines = consignedDay.created.length || consignedDay.withdrawn.length || consignedDay.pending.length
    ? `\nBoissons consignées :\n${consignedDay.created.map(c => `• Consignées : ${data.products.find(p => p.id === c.productId)?.name || 'Produit'} × ${c.quantity} pour ${c.clientName}, servie par ${data.employees.find(e => e.id === c.employeeId)?.name || 'serveuse'} — ${c.paid ? 'déjà payée' : 'à payer au retrait'} (${fcfa(c.amount)}) — ${approvalText(c).toLowerCase()}`).join('\n')}${consignedDay.withdrawn.filter(c => c.date !== date).map(c => `\n• ${data.products.find(p => p.id === c.productId)?.name || 'Produit'} × ${c.quantity} pour ${c.clientName} — ${withdrawalMention(c, data.employees)}`).join('')}\nEncore en attente de retrait : ${consignedDay.pending.length} consignation(s), ${fcfa(consignedDay.pending.reduce((n, c) => n + c.amount, 0))}.`
    : '';
  return `${data.settings.barName} — ${dateLabel(date)}\n${data.pendingOperations ? 'PROVISOIRE — opérations locales à synchroniser.\n' : ''}Marchandise prise : ${fcfa(sheets.reduce((sum, sheet) => sum + receivedValue(sheet), 0))}\nVentes déclarées : ${fcfa(s.sales)}\nCash : ${fcfa(s.cash)}\nMobile Money : ${fcfa(s.momo)}\nTotal effectivement remis : ${fcfa(s.cash + s.momo)}\nDépenses : ${fcfa(s.expense)}\nManquants initiaux : ${fcfa(s.shortage)}\nCrédits clients initiaux : ${fcfa(s.credit)}${lossLines}${consignmentLines}${productLines}\n${sheets.length} prises / fiches enregistrées, dont ${sheets.filter(sheet => sheet.collectionStatus === 'pending').length} à pointer.\nLes remboursements et dépôts au promoteur sont suivis séparément.`;
}
