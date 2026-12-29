import type { Data, Movement, Product } from '../types';
import { approvalRejected } from './approvals';
import { familyOf, quantityLabel } from './business';

export interface StockBreakdown {
  /** Quantité encore en réserve, ou null si la répartition n'est pas suivie. */
  available: number | null;
  /** Quantité confiée au comptoir (tous gérants), ou null si inconnue. */
  counter: number | null;
  /** Dont bouteilles consignées encore présentes au comptoir (mises de côté). */
  consigned: number;
  /** Comptoir encore disponible à la vente : confié − consignées, ou null. */
  counterAvailable: number | null;
  /** Total physique du bar. */
  total: number;
  badge: 'Réserve vide' | 'Réserve basse' | 'Réserve à compter' | null;
}

/**
 * Répartition réserve / comptoir d'un produit.
 * Ne jamais inventer un zéro : si la réserve n'est pas suivie
 * (reserveVersion absent) ou pas encore comptée (reserveStock null),
 * disponible et confié restent inconnus.
 */
export function stockBreakdown(product: Product, reserveVersion?: number, consigned = 0): StockBreakdown {
  const total = product.stock;
  if (reserveVersion !== 1 || product.reserveStock == null) {
    return { available: null, counter: null, consigned, counterAvailable: null, total, badge: 'Réserve à compter' };
  }
  const available = product.reserveStock;
  const counter = total - available;
  const badge = available === 0 ? 'Réserve vide' : available <= product.threshold ? 'Réserve basse' : null;
  return { available, counter, consigned, counterAvailable: counter - consigned, total, badge };
}

export const reserveNeedsAttention = (product: Product, reserveVersion?: number) =>
  stockBreakdown(product, reserveVersion).badge !== null;

/** Produits dont la réserve est vide, basse ou à compter (repli : total bas si répartition non suivie). */
export function lowReserveProducts(data: Pick<Data, 'products' | 'reserveVersion'>): Product[] {
  if (data.reserveVersion !== 1) return data.products.filter(p => p.stock <= p.threshold);
  return data.products.filter(p => reserveNeedsAttention(p, data.reserveVersion));
}

export function formatQuantity(product: Product, value: number): string {
  if (product.stockUnit === 'case' && product.family === undefined) return `${value} casiers / cartons`;
  return quantityLabel(product, value);
}

export const unitLabel = (product: Product) =>
  product.stockUnit === 'case' && product.family === undefined ? 'casiers / cartons'
    : familyOf(product) === 'sobebra' ? 'bouteilles' : 'unités';

/** Texte compact : « Disponible en réserve : 0 · Confié au comptoir : 48 · Total physique : 48 ». */
export function stockBreakdownText(product: Product, reserveVersion?: number, consigned = 0): string {
  const b = stockBreakdown(product, reserveVersion, consigned);
  if (b.available === null || b.counter === null) {
    return `Disponible en réserve : réserve à compter · Confié au comptoir : répartition non suivie · Total physique : ${formatQuantity(product, b.total)}`;
  }
  const consignedText = b.consigned > 0
    ? ` · dont consignées : ${formatQuantity(product, b.consigned)} (disponibles à la vente au comptoir : ${formatQuantity(product, b.counterAvailable || 0)})` : '';
  return `Disponible en réserve : ${formatQuantity(product, b.available)} · Confié au comptoir : ${formatQuantity(product, b.counter)}${consignedText} · Total physique : ${formatQuantity(product, b.total)} (${b.available} + ${b.counter} = ${b.total} ${unitLabel(product)})`;
}

export const lossReasonLabels = { casse: 'Casse', fuite: 'Fuite' } as const;
export const lossSourceLabels = { reserve: 'Réserve', counter: 'Comptoir' } as const;

export const isLoss = (movement: Movement) => movement.type === 'loss';
export const lossQuantity = (movement: Movement) => Math.abs(movement.quantity);

/** Toutes les déclarations, y compris rejetées (historique visible avec statut et motif). */
export function allLossesInRange(data: Pick<Data, 'movements'>, from?: string, to?: string): Movement[] {
  return data.movements.filter(m => isLoss(m) && (!from || m.date >= from) && (!to || m.date <= to));
}

/**
 * Pertes effectives : une casse/fuite rejetée par l'administrateur a vu son
 * stock restauré, elle ne compte dans aucun total de pertes ni rapport.
 * En attente d'approbation, l'effet provisoire compte (réalité physique).
 */
export function lossesInRange(data: Pick<Data, 'movements'>, from?: string, to?: string): Movement[] {
  return allLossesInRange(data, from, to).filter(m => !approvalRejected(m));
}

export function lossTotals(movements: Movement[]) {
  return movements.filter(m => !approvalRejected(m)).reduce((total, m) => ({
    quantity: total.quantity + lossQuantity(m),
    saleAmount: total.saleAmount + (m.saleAmount || 0),
    costAmount: total.costAmount + (m.costAmount || 0),
    count: total.count + 1,
  }), { quantity: 0, saleAmount: 0, costAmount: 0, count: 0 });
}
