import type { Data } from '../types';
import { declaredProductSales, productCostAmount } from './domain';
import { lineAmount, pricedAmount } from './business';

export interface ProductExportRow { id: string; name: string; family: string; units: number; cases: number; sales: number; cost: number; gain: number }
export interface ProductDetailRow { id: string; date: string; name: string; family: string; units: number; cases: number; price: number; priceQuantity: number; casePrice: number; sales: number; cost: number; gain: number; reference: string }
export function productReport(data: Data, from: string, to: string, family: string, source: string) {
  const products = new Map(data.products.map(p => [p.id, p]));
  const details: ProductDetailRow[] = source === 'inventory'
    ? (data.inventories || []).filter(i => i.kind === 'periodic' && i.date >= from && i.date <= to && !data.stockReversals?.some(r => r.inventoryId === i.id)).flatMap(i => i.lines.map(l => {
      const sales = pricedAmount(l.sold, l.price, l.priceQuantity), cost = l.sold * l.cost;
      return { id: l.productId, date: i.date, name: products.get(l.productId)?.name || 'Produit archivé', family: products.get(l.productId)?.family || 'other', units: l.sold, cases: 0, price: l.price, priceQuantity: l.priceQuantity || 1, casePrice: 0, sales, cost, gain: sales - cost, reference: `Inventaire ${i.id} · depuis ${l.openingAt.slice(0, 10)}` };
    }))
    : declaredProductSales(data, from, to).map(l => {
      const sales = lineAmount(l), cost = productCostAmount(l);
      return { id: l.productId, date: l.date || to, name: l.name || products.get(l.productId)?.name || 'Produit archivé', family: products.get(l.productId)?.family || 'other', units: l.sold, cases: l.casesSold || 0, price: l.price, priceQuantity: l.priceQuantity || 1, casePrice: l.casePrice || 0, sales, cost, gain: sales - cost, reference: data.closures.some(c => c.date === l.date && c.productTotals?.length) ? 'Rapport quotidien validé' : 'Fiche détaillée' };
    });
  const detailRows = details.filter(r => family === 'all' || r.family === family).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const rows = new Map<string, ProductExportRow>();
  for (const p of data.products.filter(p => family === 'all' || (p.family || 'other') === family)) rows.set(p.id, { id: p.id, name: p.name, family: p.family || 'other', units: 0, cases: 0, sales: 0, cost: 0, gain: 0 });
  for (const d of detailRows) {
    const row = rows.get(d.id) || { id: d.id, name: d.name, family: d.family, units: 0, cases: 0, sales: 0, cost: 0, gain: 0 };
    row.units += d.units; row.cases += d.cases; row.sales += d.sales; row.cost += d.cost; row.gain += d.gain; rows.set(d.id, row);
  }
  const missingDates = source === 'inventory' ? [] : [...new Set(data.sheets.filter(s => s.status === 'validated' && s.mode === 'amount' && s.date >= from && s.date <= to && !data.closures.some(c => c.date === s.date && c.productTotals?.length)).map(s => s.date))].sort();
  return { rows: [...rows.values()].sort((a, b) => b.units - a.units || b.sales - a.sales || a.name.localeCompare(b.name)), detailRows, missingDates };
}
export const productTotals = (rows: { units: number; cases: number; sales: number; cost: number; gain: number }[]) => rows.reduce((t, r) => ({ units: t.units + r.units, cases: t.cases + r.cases, sales: t.sales + r.sales, cost: t.cost + r.cost, gain: t.gain + r.gain }), { units: 0, cases: 0, sales: 0, cost: 0, gain: 0 });
