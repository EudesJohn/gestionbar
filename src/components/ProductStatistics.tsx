import { useEffect, useMemo, useState } from 'react';
import { Download, TrendingUp, Package, Wine } from 'lucide-react';
import { useStore } from '../store';
import { dateLabel, fcfa, money, shiftDate, today } from '../lib/format';
import { Badge, Button, Empty, Field, Input, Select, Stat } from './ui';
import { FamilyFilter } from './BottleStockPages';
import { exportProductStatistics } from '../lib/product-export';
import { productReport, productTotals } from '../lib/product-reports';
import { reportPeriodLabels, reportRange } from '../lib/reports';
import type { AnalyticsPeriod, Grouping } from '../lib/analytics';

export function ProductStatistics({ notify, initialPeriod = 'day', initialDate }: { notify: (s: string) => void; initialPeriod?: AnalyticsPeriod; initialDate?: string }) {
  const { data, profile } = useStore();
  const [period, setPeriod] = useState<AnalyticsPeriod>(initialPeriod), [date, setDate] = useState(initialDate || today());
  const [family, setFamily] = useState('all'), [source, setSource] = useState('declared'), [grouping, setGrouping] = useState<Grouping>('day'), [exporting, setExporting] = useState(false);
  useEffect(() => { setPeriod(initialPeriod); if (initialDate) setDate(initialDate); }, [initialPeriod, initialDate]);
  const { from, to } = reportRange(date, period);
  const { rows, detailRows, missingDates } = useMemo(() => productReport(data, from, to, family, source), [data, from, to, family, source]);
  const totals = productTotals(rows), best = rows.find(r => r.units > 0), admin = profile?.role === 'admin';
  const buckets = new Map<string, typeof detailRows>();
  for (const row of detailRows) {
    const key = grouping === 'month' ? row.date.slice(0, 7) : grouping === 'week' ? shiftDate(row.date, -((new Date(`${row.date}T12:00:00Z`).getUTCDay() + 6) % 7)) : row.date;
    buckets.set(key, [...(buckets.get(key) || []), row]);
  }
  const save = async (format: 'pdf' | 'xlsx') => {
    setExporting(true);
    try { await exportProductStatistics(rows, format, { from, to, family, source, period, barName: data.settings.barName, includeCosts: admin, provisional: !!data.pendingOperations, detailRows, missingDates }); notify(`Rapport produits ${reportPeriodLabels[period].toLowerCase()} exporté.`); }
    catch { notify('L’export a échoué. Réessayez.'); } finally { setExporting(false); }
  };
  return <section className="product-statistics">
    <div className="analytics-toolbar"><div><h2>Ventes et gain par produit</h2><p>{dateLabel(from)} au {dateLabel(to)} · rapport des produits de l’établissement</p></div><div className="toolbar-right">
      <Select aria-label="Origine des ventes produits" value={source} onChange={e => setSource(e.target.value)}><option value="declared">Ventes déclarées</option><option value="inventory">Comptages physiques</option></Select>
      <Select aria-label="Période des ventes produits" value={period} onChange={e => setPeriod(e.target.value as AnalyticsPeriod)}>{Object.entries(reportPeriodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select>
      <Field label="Date du rapport produits"><Input type="date" max={today()} value={date} onChange={e => { if (e.target.value) setDate(e.target.value); }} required /></Field><FamilyFilter value={family} onChange={setFamily} />
    </div></div>
    <div className="stats-grid three"><Stat icon={Package} label="Bouteilles / unités vendues" value={money(totals.units)} unit="unités" /><Stat icon={Wine} label={period === 'day' ? 'Produit le plus vendu du jour' : period === 'week' ? 'Produit le plus vendu de la semaine' : 'Produit le plus vendu du mois'} value={best?.name || 'Aucune vente'} unit={best ? `${best.units} unités` : ''} /><Stat icon={TrendingUp} label={admin ? 'Gain total' : 'Ventes produits totales'} value={money(admin ? totals.gain : totals.sales)} /></div>
    <section className="panel"><div className="list-toolbar"><strong>Classement par quantité vendue</strong><div className="page-actions"><Button variant="secondary" disabled={exporting} icon={Download} onClick={() => void save('xlsx')}>Excel produits</Button><Button disabled={exporting} icon={Download} onClick={() => void save('pdf')}>PDF produits</Button></div></div>
      <div className="table-scroll"><table><thead><tr><th>Rang / produit</th><th>Quantité</th><th>Dont casiers</th><th>Ventes</th>{admin && <><th>Coût</th><th>Gain</th></>}</tr></thead><tbody>{rows.filter(r => r.units > 0).map((r, i) => <tr key={r.id}><td>{i + 1}. {r.name}</td><td>{r.units}</td><td>{r.cases}</td><td>{fcfa(r.sales)}</td>{admin && <><td>{fcfa(r.cost)}</td><td className="strong">{fcfa(r.gain)}</td></>}</tr>)}</tbody><tfoot><tr><td>TOTAL</td><td>{totals.units}</td><td>{totals.cases}</td><td>{fcfa(totals.sales)}</td>{admin && <><td>{fcfa(totals.cost)}</td><td>{fcfa(totals.gain)}</td></>}</tr></tfoot></table></div>
      {!best && <Empty title="Aucune vente détaillée sur la période" text="Les montants globaux restent inclus dans les rapports financiers. Complétez les quantités au point de la journée pour les répartir par produit." />}
      <div className="list-toolbar"><strong>Évolution des quantités et du gain</strong><Select aria-label="Regroupement des ventes produits" value={grouping} onChange={e => setGrouping(e.target.value as Grouping)}><option value="day">Par jour</option><option value="week">Par semaine</option><option value="month">Par mois</option></Select></div>
      <div className="table-scroll"><table><thead><tr><th>Période</th><th>Quantité</th><th>Ventes FCFA</th>{admin && <><th>Coût FCFA</th><th>Gain FCFA</th></>}</tr></thead><tbody>{[...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([key, values]) => { const t = productTotals(values); return <tr key={key}><td>{grouping === 'day' ? dateLabel(key) : grouping === 'month' ? key : `Semaine du ${dateLabel(key)}`}</td><td>{t.units}</td><td>{fcfa(t.sales)}</td>{admin && <><td>{fcfa(t.cost)}</td><td>{fcfa(t.gain)}</td></>}</tr>; })}</tbody><tfoot><tr><td>TOTAL</td><td>{totals.units}</td><td>{fcfa(totals.sales)}</td>{admin && <><td>{fcfa(totals.cost)}</td><td>{fcfa(totals.gain)}</td></>}</tr></tfoot></table></div>
    </section>
    {missingDates.length > 0 && <p className="form-note"><Badge tone="orange">Rapport produit incomplet</Badge> Quantités non renseignées pour {missingDates.map(d => dateLabel(d)).join(', ')}. Les PDF indiquent ces jours et totalisent seulement les quantités connues.</p>}
    {source === 'inventory' && <p className="form-note">Les ventes déduites sont rattachées à la date du comptage et couvrent l’intervalle depuis le précédent inventaire. Elles ne s’ajoutent pas aux ventes déclarées. Les casiers vendus ne sont pas connus par le comptage.</p>}
  </section>;
}
