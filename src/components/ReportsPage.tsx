import { useMemo, useState } from 'react';
import { Banknote, CalendarDays, Download, TrendingUp, Wallet } from 'lucide-react';
import { useStore } from '../store';
import { analyze } from '../lib/analytics';
import type { AnalyticsPeriod, Grouping } from '../lib/analytics';
import { dateLabel, fcfa, money, today } from '../lib/format';
import { exportReport } from '../lib/exports';
import { reportAggregates, reportPeriodLabels, reportRange, scopedReportData, sumReportRows } from '../lib/reports';
import type { ReportAggregate } from '../lib/reports';
import { AnalyticsPanels, PaymentDonut, SalesTrend, TrendBadge } from './charts/AnalyticsPanels';
import { Badge, Button, Empty, Field, Input, PageTitle, SectionTitle, Select, Stat } from './ui';
import { ActionButton } from './Help';
import { ProductStatistics } from './ProductStatistics';

export function ReportsPage({ date, setDate, notify }: { date: string; setDate: (date: string) => void; notify: (message: string) => void }) {
  const { data, profile, profiles } = useStore();
  const [period, setPeriod] = useState<AnalyticsPeriod>('day');
  const [grouping, setGrouping] = useState<Grouping>('day');
  const [selectedManager, setManager] = useState('');
  const [employeeId, setEmployee] = useState('');
  const [exporting, setExporting] = useState(false);
  const managerId = profile?.role === 'manager' ? profile.id : selectedManager;
  const knownProfiles = useMemo(() => [...profiles.filter(p => p.id !== profile?.id), ...(profile ? [profile] : [])], [profiles, profile]);
  const managerIds = [...new Set([...knownProfiles.filter(p => p.role === 'manager' || p.id === profile?.id).map(p => p.id), ...data.managerLedger.map(l => l.managerId), ...data.sheets.flatMap(s => s.managerId ? [s.managerId] : [])])];
  const { from, to } = reportRange(date, period);
  const reportData = useMemo(() => scopedReportData(data, managerId, employeeId), [data, managerId, employeeId]);
  const analytics = useMemo(() => analyze(reportData, from, to, grouping), [reportData, from, to, grouping]);
  const { sheets, totals, previous } = analytics;
  const aggregates = reportAggregates(reportData, sheets, knownProfiles, from, to);
  const allTotals = sumReportRows(aggregates.managers);
  const scope = `${managerId ? `Gérant : ${knownProfiles.find(p => p.id === managerId)?.name || 'Compte historique'}` : 'Tous les gérants'} · ${employeeId ? `Serveuse : ${data.employees.find(e => e.id === employeeId)?.name}` : 'Toutes les serveuses'}`;
  const download = async (format: 'pdf' | 'xlsx') => {
    setExporting(true);
    try {
      await exportReport(reportData, sheets, format, `${period}-${from}_${to}${managerId ? '-gerant' : ''}${employeeId ? '-serveuse' : ''}`, knownProfiles, { from, to, title: reportPeriodLabels[period].toLowerCase(), scope, includeCosts: profile?.role === 'admin' });
      notify(`Rapport ${format === 'pdf' ? 'PDF' : 'Excel'} téléchargé.`);
    } catch { notify('Le téléchargement a échoué. Réessayez.'); } finally { setExporting(false); }
  };
  return <>
    <PageTitle eyebrow="LES COMPTES DE LA PÉRIODE" title="Rapports & performance" description="Rapports complets du bar, d’un gérant ou d’une serveuse, avec tous les totaux."
      actions={<><Button variant="secondary" icon={Download} disabled={exporting} onClick={() => void download('xlsx')}>Excel</Button><Button icon={Download} disabled={exporting} onClick={() => void download('pdf')}>Rapport PDF</Button></>} />
    <div className="analytics-toolbar reports-toolbar">
      <div className="segmented" role="group" aria-label="Période du rapport">{(Object.entries(reportPeriodLabels) as [AnalyticsPeriod, string][]).map(([value, label]) => <ActionButton type="button" key={value} aria-pressed={period === value} className={period === value ? 'active' : ''} onClick={() => { setPeriod(value); setGrouping(value === 'month' ? 'week' : 'day'); }}>{label}</ActionButton>)}</div>
      <div className="date-input"><CalendarDays size={16} /><Input type="date" aria-label="Date du rapport" value={date} max={today()} onChange={event => { if (event.target.value) setDate(event.target.value); }} /></div>
    </div>
    <div className="form-grid report-filters">
      {profile?.role === 'admin' ? <Field label="Gérant du rapport"><Select value={selectedManager} onChange={e => setManager(e.target.value)}><option value="">Tous les gérants</option>{managerIds.map(id => <option value={id} key={id}>{knownProfiles.find(p => p.id === id)?.name || `Compte ${id.slice(0, 8)}`}</option>)}</Select></Field> : <p className="form-note">Rapport de votre compte : <strong>{profile?.name}</strong></p>}
      <Field label="Serveuse du rapport"><Select value={employeeId} onChange={e => setEmployee(e.target.value)}><option value="">Toutes les serveuses</option>{data.employees.map(e => <option key={e.id} value={e.id}>{e.name}{e.status === 'departed' ? ' · ancien contrat' : ''}</option>)}</Select></Field>
    </div>
    <div className="report-period-label"><span>{reportPeriodLabels[period]} · du {dateLabel(from)} au {dateLabel(to)} · {scope}</span><TrendBadge current={totals.sales} previous={previous.sales} /></div>
    <div className="stats-grid">
      <Stat label="Marchandise prise" value={money(allTotals.merchandise)} icon={TrendingUp} />
      <Stat label="Cash rapporté" value={money(totals.cash)} icon={Banknote} color="blue" />
      <Stat label="Mobile Money rapporté" value={money(totals.momo)} icon={Wallet} color="purple" />
      <Stat label="Total cash + Momo remis" value={money(totals.cash + totals.momo)} icon={Banknote} />
      <Stat label="Dépenses" value={money(totals.expense)} icon={Wallet} color="purple" />
      <Stat label="Crédits clients" value={money(totals.credit)} icon={Wallet} color="blue" />
      <Stat label="Manquants" value={money(totals.shortage)} icon={Wallet} color="orange" />
      <Stat label="Dépôts au promoteur" value={money(allTotals.deposits)} icon={Banknote} color="blue" />
    </div>
    {allTotals.pending > 0 && <p className="form-note"><Badge tone="orange">Rapport provisoire</Badge> {allTotals.pending} prise(s) attendent le point de la journée. Leur marchandise est incluse ; les montants rapportés restent à renseigner.</p>}
    <ReportTable title="Rapport des gérants" firstColumn="Gérant" rows={aggregates.managers} ledger />
    <ReportTable title="Rapport des serveuses" firstColumn="Serveuse" rows={aggregates.employees} />
    <ReportTable title="Totaux par jour" firstColumn="Date" rows={aggregates.days} ledger dates />
    <div className="analytics-lead"><SalesTrend data={reportData} from={from} to={to} grouping={grouping} onGrouping={setGrouping} /><PaymentDonut data={reportData} from={from} to={to} /></div>
    <AnalyticsPanels data={reportData} from={from} to={to} grouping={grouping} extended admin={profile?.role === 'admin'} />
    {data.featureVersion === 4 && <ProductStatistics notify={notify} initialPeriod={period} initialDate={date} />}
    <div className="info-box page-info"><TrendingUp size={20} /><p>Le PDF et Excel contiennent le journal de chaque prise, les points, les dépenses, les clients à crédit, les dettes, les règlements, les remises et dépôts, les soldes des gérants et les observations. Les quantités produits concernent l’établissement entier lorsqu’elles ont été saisies au point de la journée. Les remboursements restent séparés des ventes.</p></div>
  </>;
}

function ReportTable({ title, firstColumn, rows, ledger = false, dates = false }: { title: string; firstColumn: string; rows: ReportAggregate[]; ledger?: boolean; dates?: boolean }) {
  const total = sumReportRows(rows);
  const cells = (row: ReportAggregate) => <><td className="numeric">{row.entries}</td>{(['merchandise', 'sales', 'cash', 'momo', 'returned', 'expenses', 'credits', 'shortage'] as const).map(key => <td className={`numeric ${key === 'shortage' && row[key] ? 'orange-text' : ''}`} key={key}>{fcfa(row[key])}</td>)}{ledger && <><td className="numeric">{fcfa(row.entrusted)}</td><td className="numeric">{fcfa(row.deposits)}</td><td className="numeric">{fcfa(row.repayments)}</td></>}<td className="numeric">{row.pending}</td></>;
  return <section className="panel secondary-section"><SectionTitle title={title} description="Totaux de la période sélectionnée · montants en FCFA" /><div className="table-scroll secondary-section"><table><thead><tr><th>{firstColumn}</th><th>Prises / fiches</th><th>Marchandise prise</th><th>Ventes déclarées</th><th>Cash</th><th>Mobile Money</th><th>Total rapporté</th><th>Dépenses</th><th>Crédits clients</th><th>Manquants</th>{ledger && <><th>Confiée nette</th><th>Dépôts nets</th><th>Remboursements</th></>}<th>À pointer</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td><strong>{dates ? dateLabel(row.name) : row.name}</strong></td>{cells(row)}</tr>)}</tbody><tfoot><tr><td>TOTAL</td>{cells(total)}</tr></tfoot></table></div>{!rows.length && <Empty title="Aucune opération sur cette période" text="Choisissez une autre date ou élargissez les filtres." />}</section>;
}
