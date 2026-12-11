import type { Data, Profile } from '../types';
import { attendanceLabels, attendanceRoster } from './attendance';
import { summary } from './domain';
import { dateLabel, fcfa } from './format';

export async function exportDailyReceipt(data: Data, date: string, manager: Profile) {
  const { jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const pdf = new jsPDF({ orientation: 'landscape', format: 'a4' });
  const text = (value: string) => value.replace(/[\u202f\u00a0]/g, ' ').replace(/[—–]/g, '-');
  const money = (value: number) => text(fcfa(value));
  const sheets = data.sheets.filter(s => s.date === date && s.managerId === manager.id && s.status === 'validated' && s.entrySource === 'daily_receipt');
  const totals = summary(sheets);
  const point = data.dailyManagerPoints?.find(p => p.date === date && p.managerId === manager.id);
  const roster = attendanceRoster(data, date);
  const provisional = !!data.pendingOperations || !point;
  pdf.setFontSize(18); pdf.setTextColor('#143d32'); pdf.text(text(data.settings.barName), 14, 17);
  pdf.setFontSize(12); pdf.text(text(`Fiche journalière du ${dateLabel(date)}`), 14, 26);
  pdf.setFontSize(10); pdf.text(text(`Gérant : ${manager.name}${provisional ? ' | PROVISOIRE' : ' | Point validé'}`), 14, 34);
  autoTable(pdf, { startY: 41, head: [['Serveuse', 'Situation', 'Cash remis', 'Momo', 'Manquant', 'Dettes clients', 'Total déclaré']],
    body: roster.map(employee => {
      const a = data.attendance?.find(a => a.date === date && a.employeeId === employee.id);
      const t = summary(sheets.filter(s => s.employeeId === employee.id));
      return [text(employee.name), text(a ? attendanceLabels[a.status] : 'À renseigner'), money(t.cash), money(t.momo), money(t.shortage), money(t.credit), money(t.sales)];
    }),
    foot: [['TOTAL', '', money(totals.cash), money(totals.momo), money(totals.shortage), money(totals.credit), money(totals.sales)]],
    showFoot: 'lastPage', headStyles: { fillColor: [20, 61, 50] }, footStyles: { fillColor: [228, 239, 232], textColor: [20, 61, 50] }, styles: { fontSize: 9, cellPadding: 2.5 }, margin: { left: 14, right: 14, bottom: 35 } });
  let y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9;
  if (y > 153) { pdf.addPage(); y = 20; }
  pdf.setFontSize(10);
  pdf.text(text(`Sobebra : ${money(point?.sobebra || 0)}    |    Autres produits : ${money(point?.other || 0)}    |    Total : ${money(totals.sales)}`), 14, y);
  pdf.setFontSize(9);
  pdf.text(text('Le cash et le Momo ci-dessus sont les sommes réellement remises. La répartition par famille conserve le total.'), 14, y + 7);
  pdf.text(text('Les manquants sont à la charge de la serveuse. Les dettes clients servent au suivi et ne sont pas retenues sur son salaire.'), 14, y + 13);
  pdf.text(text('N’a pas travaillé : retenue de 1 000 FCFA par jour. Repos hebdomadaire : aucune retenue.'), 14, y + 19);
  const clients = sheets.flatMap(s => (s.clientCredits || []).map(c => [text(data.employees.find(e => e.id === s.employeeId)?.name || ''), text(c.client), text(c.contact), money(c.amount)]));
  if (clients.length) autoTable(pdf, { startY: y + 26, head: [['Serveuse', 'Client', 'Numéro', 'Montant dû']], body: clients, headStyles: { fillColor: [20, 61, 50] }, styles: { fontSize: 8, cellPadding: 2 }, margin: { left: 14, right: 14, bottom: 20 } });
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { pdf.setPage(i); pdf.setFontSize(8); pdf.text(text(`${date} | ${manager.name}${provisional ? ' | PROVISOIRE' : ''} | ${i} / ${pages}`), 14, 200); }
  pdf.save(`fiche-journaliere-${date}-${manager.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.pdf`);
}
