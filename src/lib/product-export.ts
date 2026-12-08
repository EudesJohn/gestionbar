import type { ProductDetailRow, ProductExportRow } from './product-reports';
import { productTotals } from './product-reports';
import { downloadReport } from './report-export';
import { reportPeriodLabels } from './reports';
import type { AnalyticsPeriod } from './analytics';

export async function exportProductStatistics(rows: ProductExportRow[], format: 'pdf' | 'xlsx', options: { from: string; to: string; family: string; source: string; period: AnalyticsPeriod; barName: string; includeCosts: boolean; provisional: boolean; detailRows: ProductDetailRow[]; missingDates: string[] }) {
  const { from, to, family, source, period, barName, includeCosts, provisional, detailRows, missingDates } = options;
  const origin = source === 'inventory' ? 'Comptages physiques, à la date du comptage' : 'Ventes des fiches détaillées et rapports quotidiens de produits validés';
  const total = productTotals(rows), familyName = (name: string) => name === 'sobebra' ? 'Sobebra' : 'Autres produits';
  const notes = [`${barName} - Rapport produits ${reportPeriodLabels[period].toLowerCase()}`, `${from} au ${to} | ${family === 'all' ? 'Toutes les familles' : familyName(family)} | FCFA`, origin, provisional ? 'PROVISOIRE - opérations locales à synchroniser' : 'Données validées', missingDates.length ? `INCOMPLET - quantités globales non renseignées pour : ${missingDates.join(', ')}. Totaux des seuls détails connus.` : 'Totaux des quantités connues sur la période sélectionnée.', 'Le nombre de casiers fait partie des bouteilles vendues. Le prix du tarif s’applique à la quantité du tarif (exemple : 1 000 FCFA pour 3 bouteilles).', 'Les tarifs enregistrés restent conservés. Les prises en montant seul ne permettent pas de déduire la répartition des produits.', ...(source === 'inventory' ? ['Les quantités couvrent l’intervalle depuis le précédent comptage. Les casiers vendus ne sont pas déterminables et ces ventes ne s’ajoutent pas aux déclarations.'] : [])];
  const name = `ventes-produits-${period}-${source}-${from}_${to}`;
  const buckets = new Map<string, ProductDetailRow[]>(); for (const detail of detailRows) buckets.set(detail.date, [...(buckets.get(detail.date) || []), detail]);
  const daily = [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([date, entries]) => ({ date, ...productTotals(entries) }));
  const sections = [
    { title: 'Totaux par produit', head: ['Produit', 'Famille', 'Unités', 'Dont casiers', 'Ventes FCFA', ...(includeCosts ? ['Coût FCFA', 'Gain FCFA'] : [])], body: rows.map(r => [r.name, familyName(r.family), r.units, source === 'inventory' ? 'Non connu' : r.cases, r.sales, ...(includeCosts ? [r.cost, r.gain] : [])]), foot: ['TOTAL', '', total.units, source === 'inventory' ? 'Non connu' : total.cases, total.sales, ...(includeCosts ? [total.cost, total.gain] : [])] },
    { title: 'Totaux par jour', head: ['Date', 'Unités', 'Dont casiers', 'Ventes FCFA', ...(includeCosts ? ['Coût FCFA', 'Gain FCFA'] : [])], body: daily.map(r => [r.date, r.units, source === 'inventory' ? 'Non connu' : r.cases, r.sales, ...(includeCosts ? [r.cost, r.gain] : [])]), foot: ['TOTAL', total.units, source === 'inventory' ? 'Non connu' : total.cases, total.sales, ...(includeCosts ? [total.cost, total.gain] : [])] },
    { title: 'Détail quotidien des produits et tarifs', head: ['Date', 'Produit', 'Famille', 'Unités', 'Dont casiers', 'Prix du tarif', 'Quantité du tarif', 'Prix casier', 'Ventes', ...(includeCosts ? ['Coût', 'Gain'] : []), 'Origine / période du comptage'], body: detailRows.map(r => [r.date, r.name, familyName(r.family), r.units, source === 'inventory' ? 'Non connu' : r.cases, r.price, r.priceQuantity, r.casePrice || '', r.sales, ...(includeCosts ? [r.cost, r.gain] : []), r.reference]), foot: ['TOTAL', '', '', total.units, source === 'inventory' ? 'Non connu' : total.cases, '', '', '', total.sales, ...(includeCosts ? [total.cost, total.gain] : []), ''] },
  ];
  if (format === 'xlsx') {
    const { Workbook } = await import('exceljs'); const book = new Workbook();
    const guide = book.addWorksheet('Lecture'); guide.getColumn(1).width = 120; notes.forEach(note => guide.addRow([note])); guide.getRow(1).font = { bold: true, size: 16 };
    for (const section of sections) { const ws = book.addWorksheet(section.title.slice(0, 31)); ws.columns = section.head.map((header, i) => ({ header, key: String(i), width: i < 3 ? 28 : 22 })); section.body.forEach(r => ws.addRow(r)); ws.addRow(section.foot).font = { bold: true }; ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF143D32' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; }
    downloadReport(new Blob([await book.xlsx.writeBuffer() as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${name}.xlsx`);
  } else {
    const { jsPDF } = await import('jspdf'); const { default: autoTable } = await import('jspdf-autotable'); const pdf = new jsPDF({ orientation: 'landscape' });
    const text = (v: string | number) => typeof v === 'number' ? new Intl.NumberFormat('fr-FR').format(v).replace(/[\u00a0\u202f]/g, ' ') : v.replace(/[—–]/g, '-');
    pdf.setFontSize(18); pdf.setTextColor('#143d32'); pdf.text(pdf.splitTextToSize(notes[0], 267), 14, 20); pdf.setFontSize(9); let y = 35;
    for (const note of notes.slice(1)) { const lines = pdf.splitTextToSize(note, 267); pdf.text(lines, 14, y); y += lines.length * 5 + 3; }
    for (const section of sections) { pdf.addPage(); pdf.setFontSize(15); pdf.text(section.title, 14, 20); pdf.setFontSize(9); pdf.text(`${from} au ${to} | ${reportPeriodLabels[period]} | FCFA`, 14, 28); autoTable(pdf, { startY: 35, head: [section.head], body: section.body.length ? section.body.map(r => r.map(text)) : [['Aucune quantité renseignée', ...section.head.slice(1).map(() => '')]], foot: [section.foot.map(text)], showFoot: 'lastPage', margin: { bottom: 16 }, headStyles: { fillColor: [20, 61, 50] }, styles: { fontSize: section.head.length > 8 ? 7 : 9, cellPadding: 2, overflow: 'linebreak' } }); }
    for (let page = 1; page <= pdf.getNumberOfPages(); page++) { pdf.setPage(page); pdf.setFontSize(8); pdf.text(`${barName} | ${from} - ${to}${missingDates.length ? ' | INCOMPLET' : ''}${provisional ? ' | PROVISOIRE' : ''}`, 14, 202); pdf.text(`${page} / ${pdf.getNumberOfPages()}`, 282, 202, { align: 'right' }); }
    pdf.save(`${name}.pdf`);
  }
}
