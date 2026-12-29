import { useState } from 'react';
import { useStore } from '../store';
import { declaredProductSales } from '../lib/domain';
import { familyLabels, familyOf, quantityLabel } from '../lib/business';
import { dateLabel, money, today } from '../lib/format';
import { reportRange } from '../lib/reports';
import type { AnalyticsPeriod } from '../lib/analytics';
import type { Product } from '../types';
import { HelpScope } from './Help';
import { StockBreakdown } from './StockBreakdown';
import { lossesInRange } from '../lib/stock-display';
import { consignedQuantity } from '../lib/consignments';
import { Badge, Empty, ErrorMessage, Field, Input, SearchInput, SectionTitle, Select } from './ui';

export interface QuantityView {
  period: AnalyticsPeriod | 'custom';
  date?: string;
  from?: string;
  to?: string;
}
export interface QuantitySelection {
  quantityView: QuantityView;
  setQuantityView: (view: QuantityView) => void;
}

const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

function Quantity({ product, value }: { product: Product; value: number }) {
  if (product.stockUnit === 'case') return <>{money(value)} casiers / cartons</>;
  return <>{quantityLabel(product, value)}{familyOf(product) === 'sobebra' && <small>{money(value)} bouteilles au total</small>}</>;
}

export function ProductStockOverview({ date, quantityView, setQuantityView }: QuantitySelection & { date: string }) {
  const { data } = useStore();
  const [family, setFamily] = useState('all');
  const [search, setSearch] = useState('');
  const currentDate = today();
  const selectedDate = quantityView.date ?? date;
  const { from, to } = quantityView.period === 'custom'
    ? { from: quantityView.from || '', to: quantityView.to || '' }
    : validDate(selectedDate) ? reportRange(selectedDate, quantityView.period, currentDate) : { from: '', to: '' };
  const rangeError = !from || !to ? 'Choisissez une date de début et de fin.'
    : !validDate(from) || !validDate(to) ? 'Choisissez des dates valides.'
    : from > currentDate || to > currentDate ? 'La période ne peut pas être dans le futur.'
    : from > to ? 'La date de fin doit être égale ou postérieure à la date de début.' : '';
  const rows = data.products.filter(product => (family === 'all' || familyOf(product) === family) && product.name.toLocaleLowerCase('fr').includes(search.toLocaleLowerCase('fr')));
  const sales = rangeError ? [] : declaredProductSales(data, from, to);
  const sold = (product: Product) => sales.filter(line => line.productId === product.id).reduce((total, line) => total + line.sold, 0);
  const losses = (product: Product) => rangeError ? 0 : lossesInRange(data, from, to).filter(m => m.productId === product.id).reduce((total, m) => total + Math.abs(m.quantity), 0);
  const reportedDates = new Set(data.closures.filter(closure => closure.productTotals?.length).map(closure => closure.date));
  const missingDates = rangeError ? [] : [...new Set(data.sheets.filter(sheet => sheet.date >= from && sheet.date <= to && sheet.status === 'validated' && sheet.mode === 'amount' && !sheet.lines.length && !reportedDates.has(sheet.date)).map(sheet => sheet.date))].sort();
  const incomplete = missingDates.length > 0;
  const periodLabel = rangeError ? 'Choisissez la période des ventes.' : from === to ? `Vendu le ${dateLabel(from)}` : `Vendu du ${dateLabel(from)} au ${dateLabel(to)}`;
  return <HelpScope value="stock"><section className="product-stock-overview panel" aria-label="Produits vendus et stock restant">
    <SectionTitle title="Produits vendus et stock restant" description={`${periodLabel} · Disponible en réserve, confié au comptoir, total physique.`} />
    <div className="stock-period-toolbar">
      <Field label="Période des quantités"><Select value={quantityView.period} onChange={event => {
        const period = event.target.value as QuantityView['period'];
        setQuantityView({ ...quantityView, period, ...(period === 'custom' ? { from: quantityView.from ?? from, to: quantityView.to ?? to } : {}) });
      }}><option value="day">Jour</option><option value="week">Semaine</option><option value="month">Mois</option><option value="custom">Personnalisée</option></Select></Field>
      {quantityView.period === 'custom' ? <>
        <Field label="Date de début"><Input type="date" max={currentDate} value={from} onChange={event => setQuantityView({ ...quantityView, from: event.target.value })} /></Field>
        <Field label="Date de fin"><Input type="date" min={validDate(from) ? from : undefined} max={currentDate} value={to} onChange={event => setQuantityView({ ...quantityView, to: event.target.value })} /></Field>
      </> : <Field label="Date des quantités"><Input type="date" max={currentDate} value={selectedDate} onChange={event => setQuantityView({ ...quantityView, date: event.target.value })} /></Field>}
    </div>
    {rangeError && <div className="stock-period-error"><ErrorMessage error={rangeError} /></div>}
    <div className="list-toolbar"><Select aria-label="Famille du stock restant" value={family} onChange={event => setFamily(event.target.value)}><option value="all">Toutes les familles</option><option value="sobebra">Sobebra</option><option value="other">Autres produits</option></Select><SearchInput value={search} onChange={setSearch} placeholder="Rechercher dans le stock restant" /></div>
    {incomplete && <p className="stock-quantity-notice"><strong>Quantités vendues à compléter.</strong> Dates concernées : {missingDates.map(day => dateLabel(day)).join(', ')}. Les points saisis uniquement en montant ne précisent pas les produits vendus. Les nombres affichés couvrent les ventes détaillées ; complétez les quantités du point de journée ou faites un inventaire pour actualiser le restant.</p>}
    <div className="table-scroll"><table aria-label="Quantités vendues, casses et stock restant par produit"><thead><tr><th>Produit</th><th>Nombre vendu</th><th>Casses et fuites</th><th>Stock restant : disponible, confié, total</th></tr></thead><tbody>{rows.map(product => {
      const quantity = sold(product);
      return <tr key={product.id}><td><strong>{product.name}</strong><small>{familyLabels[familyOf(product)]}</small></td><td>{rangeError ? '—' : incomplete && !quantity ? <Badge tone="orange">À renseigner</Badge> : <Quantity product={product} value={quantity} />}</td><td>{rangeError ? '—' : <Quantity product={product} value={losses(product)} />}</td><td><StockBreakdown product={product} reserveVersion={data.reserveVersion} consigned={consignedQuantity(data, product.id)} /></td></tr>;
    })}</tbody><tfoot><tr><td>Total des quantités<small>{rows.length} produit(s) affiché(s)</small></td><td>{rangeError ? '—' : money(rows.reduce((total, product) => total + sold(product), 0))}<small>{incomplete ? 'Ventes détaillées connues' : 'Bouteilles / unités'}</small></td><td>{rangeError ? '—' : money(rows.reduce((total, product) => total + losses(product), 0))}<small>Hors ventes</small></td><td>{money(rows.reduce((total, product) => total + product.stock, 0))}<small>Total physique, bouteilles / unités</small></td></tr></tfoot></table></div>
    {!rows.length && <Empty title="Aucun produit trouvé" text="Modifiez la famille ou la recherche pour retrouver un produit." />}
    <p className="stock-quantity-note">Quantités de tout l’établissement. Début et fin inclus dans le nombre vendu et dans les casses et fuites (jamais comptées comme vendues). Pour chaque produit : disponible en réserve + confié au comptoir = total physique. Un produit entièrement confié affiche donc 0 disponible en réserve, même si son total physique n’est pas nul.</p>
  </section></HelpScope>;
}
