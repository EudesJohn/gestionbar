import type { Product } from '../types';
import { formatQuantity, stockBreakdown, unitLabel } from '../lib/stock-display';
import { Badge } from './ui';

/**
 * Affichage unique du stock d'un produit, toujours dans cet ordre :
 * disponible en réserve (en gras), confié au comptoir, total physique,
 * avec l'équation disponible + confié = total.
 */
export function StockBreakdown({ product, reserveVersion, consigned = 0 }: { product: Product; reserveVersion?: number; consigned?: number }) {
  const b = stockBreakdown(product, reserveVersion, consigned);
  return <div className="stock-breakdown">
    <strong>Disponible en réserve : {b.available === null ? 'réserve à compter' : formatQuantity(product, b.available)}
      {b.badge && <> <Badge tone={b.badge === 'Réserve vide' ? 'red' : 'orange'}>{b.badge}</Badge></>}</strong>
    <span>Confié au comptoir : {b.counter === null ? 'répartition non suivie' : formatQuantity(product, b.counter)}{b.consigned > 0 && <> · dont consignées : {formatQuantity(product, b.consigned)} · disponibles à la vente : {formatQuantity(product, b.counterAvailable || 0)}</>}</span>
    <span>Total physique : {formatQuantity(product, b.total)}</span>
    <small>{b.available !== null && b.counter !== null
      ? `${b.available} + ${b.counter} = ${b.total} ${unitLabel(product)}`
      : 'Répartition réserve / comptoir non suivie : seul le total physique est connu.'}</small>
  </div>;
}

export function ReserveBadge({ product, reserveVersion }: { product: Product; reserveVersion?: number }) {
  const b = stockBreakdown(product, reserveVersion);
  if (!b.badge) return <Badge tone="green">Réserve disponible</Badge>;
  return <Badge tone={b.badge === 'Réserve vide' ? 'red' : 'orange'}>{b.badge}</Badge>;
}
