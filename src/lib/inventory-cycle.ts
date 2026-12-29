import type { Data } from '../types';
import { custodyValue } from './business';
import { managerFamilyBalance } from './domain';
import { consignmentPool } from './consignments';

export interface FamilyValue { sobebra: number; other: number; total: number }
const empty = (): FamilyValue => ({ sobebra: 0, other: 0, total: 0 });
function add(target: FamilyValue, family: string | undefined, value: number) {
  if (family === 'sobebra') target.sobebra += value; else target.other += value;
  target.total += value;
}

/**
 * Valeurs théoriques annoncées le jour de l'inventaire, en valeur de vente.
 * Total du bar = réserve + comptoir ; la réserve n'est jamais imputée au
 * gérant. Si la répartition d'un produit n'est pas comptée, reserve/counter
 * valent null plutôt qu'un zéro inventé.
 */
export function theoreticalValues(data: Data) {
  const total = empty(); const reserve = empty(); const counter = empty();
  let unknown = 0;
  for (const product of data.products) {
    add(total, product.family, custodyValue(product, product.stock));
    if (data.reserveVersion === 1 && product.reserveStock != null) {
      add(reserve, product.family, custodyValue(product, product.reserveStock));
      add(counter, product.family, custodyValue(product, product.stock - product.reserveStock));
    } else unknown++;
  }
  // Pool consigné présent : payé = déjà hors responsabilité du gérant
  // (à exclure du compté du comptoir), à payer = encore dedans (à inclure
  // dans le compté). Dans les deux cas, jamais un manquant.
  const pool = consignmentPool(data);
  return { total, reserve: unknown ? null : reserve, counter: unknown ? null : counter, unknown,
    consignedPaid: pool.paid, consignedUnpaid: pool.unpaid,
    consignedPaidQuantity: pool.paidQuantity, consignedUnpaidQuantity: pool.unpaidQuantity };
}

/** Théorique du comptoir d'un gérant : déjà net des ventes, manquants quotidiens et casses déclarées. */
export function managerTheoretical(data: Data, managerId: string) {
  const balance = managerFamilyBalance(data, managerId);
  return { sobebra: balance.sobebra, other: balance.other, total: balance.merchandise, unallocated: balance.unallocated };
}

export function inventoryGap(expected: FamilyValue, actualSobebra: number, actualOther: number) {
  const gapSobebra = actualSobebra - expected.sobebra;
  const gapOther = actualOther - expected.other;
  return {
    gapSobebra, gapOther,
    shortage: Math.max(0, -gapSobebra) + Math.max(0, -gapOther),
    surplus: Math.max(0, gapSobebra) + Math.max(0, gapOther),
  };
}
