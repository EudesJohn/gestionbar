import type { Data, Payroll, Sheet } from '../types';
import { receivedValue, salesValue, summary } from './domain';
import { fcfa, dateLabel, monthLabel } from './format';
import { lineAmount } from './business';

export async function exportReport(data: Data, sheets: Sheet[], format: 'pdf' | 'xlsx', period: string) {
  const rows = sheets.map(s => ({ Date: s.date, Serveuse: data.employees.find(e => e.id === s.employeeId)?.name || 'Archivée', Saisie: s.mode === 'amount' ? s.lines.length ? 'Montant global + détail complété' : 'Montant global' : 'Produits détaillés', 'Marchandise prise': receivedValue(s), 'Ventes déclarées': salesValue(s), Cash: s.cash, Momo: s.momo, 'Total remis': s.cash + s.momo, Dépenses: s.expense, 'Crédits clients': s.credit, Manquant: s.shortage, 'Importés renseignés': s.mode === 'amount' && !s.lines.length ? s.importedValue ?? 'Non renseigné' : s.lines.filter(l => data.products.find(p => p.id === l.productId)?.category === 'Importée').reduce((sum, l) => sum + lineAmount(l), 0) }));
  const totals = summary(sheets);
  const provisional = data.pendingOperations ? 'PROVISOIRE : opérations locales en attente de synchronisation.' : '';
  const taken = sheets.reduce((sum, s) => sum + receivedValue(s), 0);
  const explanation = 'Fiches détaillées : ventes calculées sur les quantités vendues et les tarifs conservés. Fiches globales historiques : montants déclarés. Total remis = cash + Momo, hors remboursements et dépôts. Crédits et manquants : montants initiaux avant remboursements.';
  const clients = sheets.flatMap(s => (s.clientCredits?.length ? s.clientCredits : s.credit ? [{ client: s.client, contact: '', amount: s.credit }] : []).map(c => ({ Date: s.date, Serveuse: data.employees.find(e => e.id === s.employeeId)?.name || 'Archivée', Client: c.client, Contact: c.contact, 'Montant initial': c.amount })));
  if (format === 'xlsx') {
    const { Workbook } = await import('exceljs'); const book = new Workbook(); const sheet = book.addWorksheet(provisional ? 'Fiches provisoires' : 'Fiches validées');
    sheet.columns = Object.keys(rows[0] || { Date: '', Serveuse: '', Saisie: '', 'Marchandise prise': '', 'Ventes déclarées': '', Cash: '', Momo: '', 'Total remis': '', Dépenses: '', 'Crédits clients': '', Manquant: '', 'Importés renseignés': '' }).map(key => ({ header: key, key, width: key === 'Serveuse' ? 25 : 23 }));
    rows.forEach(row => sheet.addRow(row));
    sheet.addRow({ Serveuse: 'TOTAL', 'Marchandise prise': taken, 'Ventes déclarées': totals.sales, Cash: totals.cash, Momo: totals.momo, 'Total remis': totals.cash + totals.momo, Dépenses: totals.expense, 'Crédits clients': totals.credit, Manquant: totals.shortage });
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF143D32' } };
    const credits = book.addWorksheet('Clients à la validation');
    credits.columns = ['Date', 'Serveuse', 'Client', 'Contact', 'Montant initial'].map(key => ({ header: key, key, width: key === 'Date' ? 14 : 28 }));
    clients.forEach(client => credits.addRow(client)); credits.getRow(1).font = { bold: true };
    const notes = book.addWorksheet('Lecture du rapport'); notes.getColumn(1).width = 120;
    notes.addRow([data.settings.barName]); notes.addRow([period]); notes.addRow([provisional || 'Montants en FCFA. Fiches validées uniquement.']);
    notes.addRow([explanation]); notes.addRow(['Une part importée non renseignée ne signifie pas zéro. Aucune marge par produit n’est calculée sur les fiches globales.']);
    const buffer = await book.xlsx.writeBuffer(); download(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `comptoir-${period}.xlsx`);
  } else {
    const { jsPDF } = await import('jspdf'); const { default: autoTable } = await import('jspdf-autotable'); const pdf = new jsPDF({ orientation: 'landscape' });
    pdf.setFontSize(22); pdf.setTextColor('#143d32'); pdf.text(`${data.settings.barName} - Rapport des fiches`, 14, 22);
    pdf.setFontSize(10); pdf.setTextColor('#63736d'); pdf.text(`${period} | Montants en FCFA`, 14, 30);
    if (provisional) { pdf.setFontSize(9); pdf.text(provisional, 14, 52); }
    pdf.setFontSize(9); pdf.text(pdf.splitTextToSize(explanation, 268), 14, 38);
    autoTable(pdf, { startY: 56, head: [['Date', 'Serveuse', 'Marchandise prise', 'Ventes déclarées', 'Cash', 'Momo', 'Total remis', 'Dépenses', 'Crédits', 'Manquant']], body: rows.map(r => [r.Date, r.Serveuse, r['Marchandise prise'], r['Ventes déclarées'], r.Cash, r.Momo, r['Total remis'], r.Dépenses, r['Crédits clients'], r.Manquant]), foot: [['TOTAL', '', taken, totals.sales, totals.cash, totals.momo, totals.cash + totals.momo, totals.expense, totals.credit, totals.shortage]], headStyles: { fillColor: [20, 61, 50] }, styles: { fontSize: 8 } });
    if (clients.length) { pdf.addPage(); pdf.setFontSize(16); pdf.text('Clients à crédit — montants à la validation', 14, 22); autoTable(pdf, { startY: 32, head: [['Date', 'Serveuse', 'Client', 'Contact', 'Montant initial']], body: clients.map(c => Object.values(c)), headStyles: { fillColor: [20, 61, 50] }, styles: { fontSize: 9 } }); }
    pdf.save(`comptoir-${period}.pdf`);
  }
}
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
  return `${data.settings.barName} — ${dateLabel(date)}\n${data.pendingOperations ? 'PROVISOIRE — opérations locales à synchroniser.\n' : ''}Marchandise prise : ${fcfa(sheets.reduce((sum, sheet) => sum + receivedValue(sheet), 0))}\nVentes déclarées : ${fcfa(s.sales)}\nCash : ${fcfa(s.cash)}\nMobile Money : ${fcfa(s.momo)}\nTotal effectivement remis : ${fcfa(s.cash + s.momo)}\nDépenses : ${fcfa(s.expense)}\nManquants initiaux : ${fcfa(s.shortage)}\nCrédits clients initiaux : ${fcfa(s.credit)}${productLines}\n${sheets.length} fiches ${data.pendingOperations ? 'enregistrées localement' : 'validées'}.\nLes remboursements et dépôts au promoteur sont suivis séparément.`;
}
function download(blob: Blob, name: string) { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
