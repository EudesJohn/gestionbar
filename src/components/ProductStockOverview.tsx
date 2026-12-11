import { useState } from 'react';
import { useStore } from '../store';
import { declaredProductSales } from '../lib/domain';
import { familyLabels, familyOf, quantityLabel } from '../lib/business';
import { dateLabel, money } from '../lib/format';
import type { Product } from '../types';
import { HelpScope } from './Help';
import { Badge, Empty, SearchInput, SectionTitle, Select } from './ui';

function Quantity({ product, value }: { product: Product; value: number }) {
  if (product.stockUnit === 'case') return <>{money(value)} casiers / cartons</>;
  return <>{quantityLabel(product, value)}{familyOf(product) === 'sobebra' && <small>{money(value)} bouteilles au total</small>}</>;
}

export function ProductStockOverview({ date }: { date: string }) {
  const { data } = useStore();
  const [family, setFamily] = useState('all');
  const [search, setSearch] = useState('');
  const rows = data.products.filter(product => (family === 'all' || familyOf(product) === family) && product.name.toLocaleLowerCase('fr').includes(search.toLocaleLowerCase('fr')));
  const sales = declaredProductSales(data, date, date);
  const sold = (product: Product) => sales.filter(line => line.productId === product.id).reduce((total, line) => total + line.sold, 0);
  const incomplete = !data.closures.some(closure => closure.date === date && closure.productTotals?.length)
    && data.sheets.some(sheet => sheet.date === date && sheet.status === 'validated' && sheet.mode === 'amount' && !sheet.lines.length);
  return <HelpScope value="stock"><section className="product-stock-overview panel" aria-label="Produits vendus et stock restant">
    <SectionTitle title="Produits vendus et stock restant" description={`Vendu le ${dateLabel(date)} · Stock restant actuel, réserve et tous les comptoirs.`} />
    <div className="list-toolbar"><Select aria-label="Famille du stock restant" value={family} onChange={event => setFamily(event.target.value)}><option value="all">Toutes les familles</option><option value="sobebra">Sobebra</option><option value="other">Autres produits</option></Select><SearchInput value={search} onChange={setSearch} placeholder="Rechercher dans le stock restant" /></div>
    {incomplete && <p className="stock-quantity-notice"><strong>Quantités vendues à compléter.</strong> Les points saisis uniquement en montant ne précisent pas les produits vendus. Les nombres affichés couvrent les ventes détaillées ; complétez les quantités du point de journée ou faites un inventaire pour actualiser le restant.</p>}
    <div className="table-scroll"><table aria-label="Quantités vendues et restantes par produit"><thead><tr><th>Produit</th><th>Nombre vendu</th><th>Nombre restant</th></tr></thead><tbody>{rows.map(product => {
      const quantity = sold(product);
      return <tr key={product.id}><td><strong>{product.name}</strong><small>{familyLabels[familyOf(product)]}</small></td><td>{incomplete && !quantity ? <Badge tone="orange">À renseigner</Badge> : <Quantity product={product} value={quantity} />}</td><td><Quantity product={product} value={product.stock} /></td></tr>;
    })}</tbody><tfoot><tr><td>Total des quantités<small>{rows.length} produit(s) affiché(s)</small></td><td>{money(rows.reduce((total, product) => total + sold(product), 0))}<small>{incomplete ? 'Ventes détaillées connues' : 'Bouteilles / unités'}</small></td><td>{money(rows.reduce((total, product) => total + product.stock, 0))}<small>Bouteilles / unités</small></td></tr></tfoot></table></div>
    {!rows.length && <Empty title="Aucun produit trouvé" text="Modifiez la famille ou la recherche pour retrouver un produit." />}
    <p className="stock-quantity-note">Quantités de tout l’établissement. Le restant est mis à jour par les ventes détaillées et les inventaires. Le total en bouteilles inclut les casiers.</p>
  </section></HelpScope>;
}
