import type { Data, Profile, Sheet } from '../types';
import { declaredProductSales, productCostAmount, receivedValue, summary } from './domain';
import { lineAmount } from './business';
import { reportAggregates, sumReportRows } from './reports';
import type { ReportAggregate } from './reports';
import { dateLabel } from './format';
import { attendanceLabels, attendanceRoster } from './attendance';
import { allLossesInRange, lossReasonLabels, lossSourceLabels, lossesInRange, lossTotals } from './stock-display';
import { approvalLabels, approvalOf, approvalText } from './approvals';
import { consignmentStatusLabel, consignmentsOf, pendingConsignments, withdrawalMention } from './consignments';

type Cell = string | number;
export interface ReportSection { title: string; headers: string[]; rows: Cell[][]; total?: Cell[] }
export interface ReportOptions { from: string; to: string; title?: string; scope?: string; includeCosts?: boolean }
const kindLabels = { loss: 'Casse / fuite au comptoir', entrust: 'Marchandise confiée', sales: 'Produits pris / vente', collection: 'Point de la journée', deposit: 'Dépôt au promoteur', repayment: 'Remboursement', reversal: 'Annulation', family_allocation: 'Répartition Sobebra / autres', inventory_adjustment: 'Inventaire du comptoir validé', consignment: 'Boissons consignées' };
const debtLabels = { shortage: 'Manquant', credit: 'Crédit client', advance: 'Avance', other: 'Autre retenue' };

export function buildReportSections(data: Data, sheets: Sheet[], profiles: Profile[], range: ReportOptions): ReportSection[] {
  const inRange = (date: string) => date >= range.from && date <= range.to;
  const employeeName = (id: string) => data.employees.find(e => e.id === id)?.name || 'Serveuse archivée';
  const managerName = (id?: string) => profiles.find(p => p.id === id)?.name || (id ? `Compte ${id.slice(0, 8)}` : 'Compte historique');
  const aggregates = reportAggregates(data, sheets, profiles, range.from, range.to);
  const totals = summary(sheets), overall = sumReportRows(aggregates.managers);
  const sum = (rows: Cell[][], column: number) => rows.reduce((n, row) => n + (typeof row[column] === 'number' ? row[column] as number : 0), 0);
  const financialHeaders = ['Responsable', 'Prises / fiches', 'Marchandise prise', 'Ventes déclarées', 'Cash', 'Mobile Money', 'Total rapporté', 'Dépenses', 'Crédits clients', 'Manquants', 'À pointer'];
  const financialRow = (r: ReportAggregate): Cell[] => [r.name, r.entries, r.merchandise, r.sales, r.cash, r.momo, r.returned, r.expenses, r.credits, r.shortage, r.pending];
  const sections: ReportSection[] = [{ title: 'Synthèse de la période', headers: ['Poste', 'Total de la période'], rows: [
    ['Prises / fiches validées', sheets.length], ['Prises en attente du point', sheets.filter(s => s.collectionStatus === 'pending').length],
    ['Marchandise prise (FCFA)', sheets.reduce((n, s) => n + receivedValue(s), 0)], ['Ventes déclarées / marchandise globale (FCFA)', totals.sales],
    ['Cash rapporté (FCFA)', totals.cash], ['Mobile Money rapporté (FCFA)', totals.momo], ['Total effectivement rapporté (FCFA)', totals.cash + totals.momo],
    ['Dépenses justifiées (FCFA)', totals.expense], ['Crédits clients initiaux (FCFA)', totals.credit], ['Manquants initiaux (FCFA)', totals.shortage],
    ['Marchandise confiée, nette des annulations (FCFA)', overall.entrusted], ['Dépôts au promoteur, nets des annulations (FCFA)', overall.deposits], ['Remboursements sur les comptes gérants (FCFA)', overall.repayments],
    ['Casses et fuites — déclarations', lossTotals(lossesInRange(data, range.from, range.to)).count],
    ['Casses et fuites — quantité (bouteilles / unités)', lossTotals(lossesInRange(data, range.from, range.to)).quantity],
    ['Casses et fuites — valeur de vente (FCFA, hors ventes et hors dépenses)', lossTotals(lossesInRange(data, range.from, range.to)).saleAmount],
    ...(range.includeCosts ? [['Casses et fuites — valeur d’achat (FCFA)', lossTotals(lossesInRange(data, range.from, range.to)).costAmount] as Cell[]] : []),
    ['Boissons consignées sur la période — déclarations', consignmentsOf(data).filter(c => inRange(c.date)).length],
    ['Boissons consignées retirées sur la période', consignmentsOf(data).filter(c => c.withdrawnOn && inRange(c.withdrawnOn)).length],
    ['Boissons consignées encore en attente (toutes dates) — quantité', pendingConsignments(data).reduce((n, c) => n + c.quantity, 0)],
    ['Boissons consignées encore en attente (toutes dates) — valeur (FCFA, hors ventes)', pendingConsignments(data).reduce((n, c) => n + c.amount, 0)],
  ] }];
  const attendance = (data.attendance || []).filter(a => inRange(a.date));
  if (attendance.length) {
    const dates = [...new Set(attendance.map(a => a.date))].sort();
    const rows = dates.flatMap(date => attendanceRoster(data, date).map(employee => {
      const a = attendance.find(row => row.date === date && row.employeeId === employee.id);
      const t = summary(sheets.filter(s => s.date === date && s.employeeId === employee.id));
      return [date, employee.name, a ? attendanceLabels[a.status] : 'À renseigner', t.cash, t.momo, t.shortage, t.credit, t.sales, a?.status === 'absent' ? 1000 : 0];
    }));
    sections.push({ title: 'Fiche journalière — toutes les serveuses', headers: ['Date', 'Serveuse', 'Situation', 'Cash remis', 'Momo', 'Manquant', 'Dettes clients', 'Total déclaré', 'Retenue absence'], rows,
      total: ['TOTAL', '', '', ...[3, 4, 5, 6, 7, 8].map(i => sum(rows, i))] });
  }
  const familyPoints = (data.dailyManagerPoints || []).filter(p => inRange(p.date)).map(p => [p.date, managerName(p.managerId), p.sobebra, p.other, p.total, p.cash, p.momo, p.shortage, p.credit]);
  if (familyPoints.length) sections.push({ title: 'Répartition quotidienne Sobebra / Autres produits', headers: ['Date', 'Gérant', 'Sobebra', 'Autres produits', 'Total inchangé', 'Cash remis', 'Momo', 'Manquants', 'Dettes clients'], rows: familyPoints, total: ['TOTAL', '', ...[2, 3, 4, 5, 6, 7, 8].map(i => sum(familyPoints, i))] });
  for (const [title, rows] of [['Totaux par serveuse', aggregates.employees], ['Totaux par gérant', aggregates.managers], ['Totaux par jour', aggregates.days]] as const) {
    const ledgerColumns = title !== 'Totaux par serveuse';
    const extend = (r: ReportAggregate) => [...financialRow(r), ...(ledgerColumns ? [r.entrusted, r.deposits, r.repayments] : [])];
    sections.push({ title, headers: [...financialHeaders, ...(ledgerColumns ? ['Confiée nette', 'Dépôts nets', 'Remboursements'] : [])], rows: rows.map(extend), total: extend(sumReportRows(rows)) });
  }
  const takes = [...sheets].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  sections.push({ title: 'Journal de toutes les prises et fiches', headers: ['Date', 'Heure', 'Référence de la prise', 'Serveuse', 'Gérant', 'Marchandise prise', 'Mode', 'État du point', 'Référence du point', 'Observation'], rows: takes.map(s => [s.date, dateLabel(s.createdAt, { hour: '2-digit', minute: '2-digit' }), s.id, employeeName(s.employeeId), managerName(s.managerId), receivedValue(s), s.mode === 'amount' ? 'Montant global' : 'Produits détaillés', s.collectionStatus === 'pending' ? 'À pointer' : 'Enregistré', s.collectionSheetId || s.id, s.note]), total: ['TOTAL', '', '', '', '', takes.reduce((n, s) => n + receivedValue(s), 0), '', '', '', ''] });
  const points = new Map<string, Sheet[]>();
  for (const s of sheets) { const key = s.collectionSheetId || s.id; points.set(key, [...(points.get(key) || []), s]); }
  sections.push({ title: 'Détail des points et encaissements', headers: ['Date', 'Serveuse', 'Gérant', 'Prises', 'Marchandise prise', 'Cash', 'Mobile Money', 'Total rapporté', 'Dépenses', 'Crédits', 'Manquant', 'État'], rows: [...points.values()].map(rows => {
    const s = rows[0], t = summary(rows);
    return [s.date, employeeName(s.employeeId), managerName(s.managerId), rows.length, rows.reduce((n, r) => n + receivedValue(r), 0), t.cash, t.momo, t.cash + t.momo, t.expense, t.credit, t.shortage, s.collectionStatus === 'pending' ? 'À pointer' : 'Enregistré'];
  }), total: ['TOTAL', '', '', sheets.length, sheets.reduce((n, s) => n + receivedValue(s), 0), totals.cash, totals.momo, totals.cash + totals.momo, totals.expense, totals.credit, totals.shortage, ''] });
  const expenses = sheets.filter(s => s.expense > 0).map(s => [s.date, employeeName(s.employeeId), managerName(s.managerId), s.expenseNote, s.expense]);
  sections.push({ title: 'Dépenses et justificatifs', headers: ['Date', 'Serveuse', 'Gérant', 'Justificatif', 'Montant'], rows: expenses, total: ['TOTAL', '', '', '', sum(expenses, 4)] });
  const effectiveLosses = lossTotals(lossesInRange(data, range.from, range.to));
  const lossRows = allLossesInRange(data, range.from, range.to).map(m => [m.date, data.products.find(p => p.id === m.productId)?.name || 'Produit archivé', Math.abs(m.quantity),
    m.lossReason ? lossReasonLabels[m.lossReason] : '', m.lossSource ? lossSourceLabels[m.lossSource] : '',
    m.lossSource === 'counter' ? managerName(m.managerId) : '—',
    approvalOf(m) === 'rejected' ? approvalText(m) : approvalLabels[approvalOf(m)],
    m.saleAmount || 0,
    ...(range.includeCosts ? [m.costAmount || 0] : []), m.note]);
  sections.push({ title: 'Casses et fuites', headers: ['Date', 'Produit', 'Quantité', 'Motif', 'Source', 'Gérant (comptoir)', 'Approbation', 'Valeur de vente', ...(range.includeCosts ? ['Valeur d’achat'] : []), 'Précision'],
    rows: lossRows, total: ['TOTAL (hors rejetées)', '', effectiveLosses.quantity, '', '', '', '', effectiveLosses.saleAmount, ...(range.includeCosts ? [effectiveLosses.costAmount] : []), 'Ni vente, ni dépense en espèces, ni manquant de serveuse'] });
  const consignmentRows = consignmentsOf(data)
    .filter(c => inRange(c.date) || (c.withdrawnOn && inRange(c.withdrawnOn)) || (c.cancelledOn && inRange(c.cancelledOn)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
    .map(c => [c.date, data.products.find(p => p.id === c.productId)?.name || 'Produit archivé', c.quantity, c.clientName,
      employeeName(c.employeeId), managerName(c.managerId), c.paid ? 'Déjà payée' : 'À payer au retrait', c.amount,
      `${consignmentStatusLabel(c)} · ${approvalLabels[approvalOf(c)]}`,
      c.status === 'withdrawn' ? withdrawalMention(c, data.employees)
        : c.status === 'cancelled' ? `Annulée le ${c.cancelledOn || ''}${c.cancellationReason ? ` · ${c.cancellationReason}` : ''}` : approvalOf(c) === 'pending' ? 'En attente d’approbation de l’administrateur, retrait après approbation' : 'En attente de retrait']);
  sections.push({ title: 'Boissons consignées', headers: ['Date de consignation', 'Produit', 'Quantité', 'Client', 'Serveuse', 'Gérant', 'Paiement', 'Valeur', 'État', 'Mention de retrait / annulation'],
    rows: consignmentRows, total: ['TOTAL', '', sum(consignmentRows, 2), '', '', '', '', sum(consignmentRows, 7), '', 'Hors ventes de produits, hors manquants'] });
  const clients = sheets.flatMap(s => (s.clientCredits?.length ? s.clientCredits : s.credit ? [{ client: s.client, contact: '', amount: s.credit }] : []).map(c => [s.date, employeeName(s.employeeId), managerName(s.managerId), c.client, c.contact, c.amount]));
  sections.push({ title: 'Détail de tous les clients à crédit', headers: ['Date', 'Serveuse', 'Gérant', 'Client', 'Contact', 'Montant initial'], rows: clients, total: ['TOTAL', '', '', '', '', sum(clients, 5)] });
  const debts = data.debts.filter(d => inRange(d.date)).map(d => [d.date, employeeName(d.employeeId), managerName(data.sheets.find(s => s.id === d.sheetId)?.managerId), debtLabels[d.kind], d.note, d.amount, d.balance]);
  sections.push({ title: 'Dettes nées pendant la période — soldes actuels', headers: ['Date de la dette', 'Serveuse', 'Gérant de la fiche', 'Nature', 'Motif / client', 'Montant initial', 'Solde actuel'], rows: debts, total: ['TOTAL', '', '', '', '', sum(debts, 5), sum(debts, 6)] });
  const repayments = data.settlements.filter(s => inRange(s.date)).map(s => { const debt = data.debts.find(d => d.id === s.debtId); return [s.date, debt ? employeeName(debt.employeeId) : 'Historique', debt ? debtLabels[debt.kind] : '', s.method === 'cash' ? 'Cash' : s.method === 'momo' ? 'Mobile Money' : s.method === 'payroll' ? 'Retenue salaire' : 'Annulation', s.note || debt?.note || '', s.amount]; });
  sections.push({ title: 'Règlements des dettes pendant la période', headers: ['Date du règlement', 'Serveuse', 'Nature', 'Mode', 'Référence', 'Montant'], rows: repayments, total: ['TOTAL (tous modes)', '', '', '', '', sum(repayments, 5)] });
  const ledger = data.managerLedger.filter(l => inRange(l.date));
  const ledgerRows = ledger.map(l => [l.date, managerName(l.managerId), kindLabels[l.kind], l.note, l.merchandiseDelta, l.sobebraDelta||0, l.otherDelta||0, l.cashDelta, l.momoDelta, l.employeeDebt, l.sheetId || '', l.reversalOf || '']);
  sections.push({ title: 'Journal complet des comptes gérants — mouvements signés', headers: ['Date', 'Gérant', 'Opération', 'Référence / motif', 'Marchandise Δ', 'Sobebra Δ', 'Autres produits Δ', 'Cash Δ', 'Momo Δ', 'Manquants / clients Δ', 'Fiche liée', 'Écriture annulée'], rows: ledgerRows, total: ['TOTAL DES MOUVEMENTS', '', '', '', sum(ledgerRows, 4), sum(ledgerRows, 5), sum(ledgerRows, 6), sum(ledgerRows, 7), sum(ledgerRows, 8), sum(ledgerRows, 9), '', ''] });
  const managerIds = [...new Set(data.managerLedger.filter(l => l.date <= range.to).map(l => l.managerId))];
  const balances = managerIds.map(id => {
    const account = data.managerLedger.filter(l => l.managerId === id);
     const sumAt = (before: boolean) => account.filter(l => before ? l.date < range.from : l.date <= range.to).reduce((t, l) => [t[0] + l.merchandiseDelta, t[1] + (l.sobebraDelta||0), t[2] + (l.otherDelta||0), t[3] + l.cashDelta, t[4] + l.momoDelta], [0, 0, 0, 0, 0]);
    const start = sumAt(true), end = sumAt(false);
     return [managerName(id), ...start, ...end, end[0] + end[3] + end[4]];
  });
   sections.push({ title: 'Soldes gérants au début et à la fin de la période', headers: ['Gérant', 'Marchandise début', 'Sobebra début', 'Autres produits début', 'Cash début', 'Momo début', 'Marchandise fin', 'Sobebra fin', 'Autres produits fin', 'Cash fin', 'Momo fin', 'Valeur totale fin'], rows: balances, total: ['TOTAL', ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(i => sum(balances, i))] });
  const custody = ledger.flatMap(l => (l.lines || []).map(line => { const sign=l.merchandiseDelta<0?-1:1;return [l.date, managerName(l.managerId), kindLabels[l.kind], data.products.find(p => p.id === line.productId)?.name || 'Produit archivé', sign*line.quantity, line.stockUnit === 'case' ? 'Casiers' : 'Bouteilles / unités', line.price, line.priceQuantity || 1, line.casePrice || '', sign*(line.amount ?? line.quantity * line.price)]; }));
  sections.push({ title: 'Détail des marchandises confiées, casses au comptoir, consignations et écritures inverses', headers: ['Date', 'Gérant', 'Opération', 'Produit', 'Quantité signée', 'Unité conservée', 'Prix du tarif', 'Quantité du tarif', 'Prix casier', 'Valeur signée de la ligne'], rows: custody,total:['TOTAL NET','','','','','','','','',sum(custody,9)] });
  const inventories = data.managerInventories.filter(i => inRange(i.date)).map(i => [i.date, managerName(i.managerId), i.expected, i.actual, i.gap, i.note]);
  sections.push({ title: 'Comptages en valeur des gérants', headers: ['Date', 'Gérant', 'Valeur attendue', 'Valeur comptée', 'Écart', 'Observation'], rows: inventories, total: ['TOTAL', '', sum(inventories, 2), sum(inventories, 3), sum(inventories, 4), ''] });
  const products = declaredProductSales(data, range.from, range.to).map(l => [l.date || '', data.products.find(p => p.id === l.productId)?.name || 'Produit archivé', l.sold, l.casesSold || 0, l.price, l.priceQuantity || 1, l.casePrice || '', lineAmount(l), ...(range.includeCosts ? [productCostAmount(l), lineAmount(l) - productCostAmount(l)] : [])]);
  if (products.length) sections.push({ title: 'Produits vendus par jour — tarifs conservés', headers: ['Date', 'Produit', 'Unités', 'Dont casiers', 'Prix du tarif', 'Quantité du tarif', 'Prix casier', 'Ventes', ...(range.includeCosts ? ['Coût', 'Gain'] : [])], rows: products, total: ['TOTAL', '', sum(products, 2), sum(products, 3), '', '', '', sum(products, 7), ...(range.includeCosts ? [sum(products, 8), sum(products, 9)] : [])] });
  const salaryRows = (data.salaryPayments || []).filter(p => inRange(p.date)).map(p => { const period = data.payPeriods?.find(q => q.id === p.periodId); return [p.date, period ? employeeName(period.employeeId) : 'Historique', period?.month || '', p.method === 'cash' ? 'Cash' : 'Mobile Money', managerName(p.author), p.amount]; });
  for (const p of data.payrolls.filter(p => inRange(p.paidOn))) salaryRows.push([p.paidOn, employeeName(p.employeeId), p.month, 'Paiement historique', '', p.net]);
  if (salaryRows.length) sections.push({ title: 'Salaires effectivement versés pendant la période', headers: ['Date du paiement', 'Serveuse', 'Période travaillée', 'Mode', 'Auteur', 'Montant payé'], rows: salaryRows, total: ['TOTAL', '', '', '', '', sum(salaryRows, 5)] });
  sections.push({ title: 'Points de journée et observations', headers: ['Date', 'Clôturée le', 'Observation', 'Produits détaillés'], rows: data.closures.filter(c => inRange(c.date)).map(c => [c.date, dateLabel(c.closedAt), c.note || 'Aucune observation', c.productTotals?.length ? 'Oui' : 'Quantités non renseignées']) });
  return sections;
}

export async function exportReport(data: Data, sheets: Sheet[], format: 'pdf' | 'xlsx', period: string, profiles: Profile[] = [], options?: ReportOptions) {
  const dates = sheets.map(s => s.date).sort();
  const range = options || { from: dates[0] || period, to: dates.at(-1) || period };
  const sections = buildReportSections(data, sheets, profiles, range);
  const title = `${data.settings.barName} — Rapport complet ${range.title || ''}`.trim();
  const provisional = !!data.pendingOperations || sheets.some(s => s.collectionStatus === 'pending');
  const notes = [
    `Du ${dateLabel(range.from)} au ${dateLabel(range.to)}. ${range.scope || 'Tous les gérants et toutes les serveuses'}. Montants en FCFA.`,
    provisional ? 'PROVISOIRE : prises à pointer ou opérations locales à synchroniser.' : 'Données validées. Les totaux couvrent uniquement la période et les filtres choisis.',
    'Chaque prise reste dans le journal. Les encaissements d’un point regroupé sont enregistrés une seule fois sur sa référence commune.',
    'Total rapporté = cash + Mobile Money. Dépenses, crédits clients et manquants expliquent le reste. Les prises à pointer ont leurs encaissements encore à renseigner.',
    'Les montants globaux désignent la marchandise prise. Les quantités par produit proviennent des fiches détaillées ou du rapport quotidien complété au point.',
    'Crédits et manquants = montants initiaux. Les soldes de dette sont ceux au moment de l’export. Les règlements et dépôts sont séparés des ventes.',
    'Les soldes des gérants incluent leur historique jusqu’aux bornes indiquées. Les remises et dépôts ne sont pas attribués à une serveuse individuelle.',
    'Casses et fuites : stock déduit à la source (réserve ou comptoir), sans débit de serveuse ni de gérant. Enregistrées par le gérant, elles sont en attente d’approbation de l’administrateur (effets provisoires) ; rejetées, le stock est restauré et elles sortent des totaux. Elles ne sont ni des ventes ni des dépenses en espèces et ne figurent pas dans les quantités vendues.',
    'Boissons consignées : mises de côté au comptoir au nom du client et de la serveuse. Payées, l’argent est dans le cash/Momo du point du jour et la valeur est sortie de la responsabilité du gérant sans être déduite une deuxième fois ; à payer, le client paie au retrait. Elles ne figurent jamais dans les quantités vendues ni dans les manquants.',
    `Édité le ${dateLabel(new Date().toISOString(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.`,
  ];
  const filename = `comptoir-${period}`.replace(/[<>:"/\\|?*]/g, '-');
  if (format === 'xlsx') {
    const { Workbook } = await import('exceljs'); const book = new Workbook();
    book.creator = data.settings.barName; book.created = new Date();
    const guide = book.addWorksheet('Lecture du rapport'); guide.getColumn(1).width = 130; guide.addRow([title]); notes.forEach(note => guide.addRow([note])); guide.getRow(1).font = { bold: true, size: 16 };
    sections.forEach((section, index) => {
      const ws = book.addWorksheet(`${index + 1} ${section.title}`.slice(0, 31).replace(/[\[\]:*?/\\]/g, '-'));
      ws.columns = section.headers.map((header, i) => ({ header, key: String(i), width: /motif|observation|référence/i.test(header) ? 40 : i < 4 ? 26 : 21 }));
      section.rows.forEach(row => ws.addRow(row));
      if (section.total) { const row = ws.addRow(section.total); row.font = { bold: true }; row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4EFE8' } }; }
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF143D32' } };
      ws.views = [{ state: 'frozen', ySplit: 1 }]; ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, section.rows.length + 1), column: section.headers.length } };
    });
    downloadReport(new Blob([await book.xlsx.writeBuffer() as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${filename}.xlsx`);
    return;
  }
  const { jsPDF } = await import('jspdf'); const { default: autoTable } = await import('jspdf-autotable');
  const pdf = new jsPDF({ orientation: 'landscape' });
  const text = (value: Cell) => typeof value === 'number' ? new Intl.NumberFormat('fr-FR').format(value).replace(/[\u202f\u00a0]/g, ' ') : value.replace(/[—–]/g, '-').replace(/Δ/g, 'variation');
  pdf.setFontSize(19); pdf.setTextColor('#143d32'); pdf.text(pdf.splitTextToSize(text(title), 265), 14, 21);
  pdf.setFontSize(9); pdf.setTextColor('#42574b');
  let top = 37;
  notes.forEach(note => { const lines = pdf.splitTextToSize(text(note), 267); pdf.text(lines, 14, top); top += lines.length * 4.4 + 3; });
  for (const section of sections) {
    pdf.addPage(); pdf.setFontSize(16); pdf.setTextColor('#143d32'); pdf.text(pdf.splitTextToSize(text(section.title), 267), 14, 20);
    pdf.setFontSize(8); pdf.text(text(`${range.from} au ${range.to} | ${range.scope || 'Rapport général'} | FCFA`), 14, 29);
    autoTable(pdf, { startY: 36, head: [section.headers.map(text)], body: section.rows.length ? section.rows.map(row => row.map(text)) : [['Aucune opération sur la période', ...section.headers.slice(1).map(() => '')]], foot: section.total ? [section.total.map(text)] : undefined, showFoot: 'lastPage', margin: { top: 16, bottom: 16 }, headStyles: { fillColor: [20, 61, 50] }, footStyles: { fillColor: [228, 239, 232], textColor: [20, 61, 50] }, styles: { fontSize: section.headers.length > 11 ? 6.2 : section.headers.length > 7 ? 7 : 8, cellPadding: 2, overflow: 'linebreak' }, alternateRowStyles: { fillColor: [247, 249, 247] } });
  }
  for (let page = 1; page <= pdf.getNumberOfPages(); page++) { pdf.setPage(page); pdf.setFontSize(8); pdf.setTextColor('#63736d'); pdf.text(`${data.settings.barName} | ${range.from} - ${range.to}${provisional ? ' | PROVISOIRE' : ''}`, 14, 202); pdf.text(`${page} / ${pdf.getNumberOfPages()}`, 282, 202, { align: 'right' }); }
  pdf.save(`${filename}.pdf`);
}
export function downloadReport(blob: Blob, name: string) { const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
