import type { Consignment, Data, Employee } from '../types';
import { dateLabel } from './format';

/**
 * Boissons consignées — lectures partagées (point du jour, stock,
 * inventaire, rapports). Le modèle comptable complet est documenté dans
 * src/types.ts (interface Consignment) et appliqué dans src/lib/domain.ts :
 * - payée : l'argent entre dans le point du jour (cash/Momo de la serveuse)
 *   et la valeur sort de la responsabilité du gérant dès la consignation
 *   (écriture « consignment », sans cash) ; la validation du point ne la
 *   déduit donc pas une deuxième fois (voir consignmentDeclaredValue) ;
 * - à payer : la valeur reste dans la responsabilité du gérant ; au retrait,
 *   le client paie, l'argent entre dans le point du jour du retrait et la
 *   valeur sort alors de la responsabilité du gérant ;
 * - au retrait, le stock physique baisse, sans autre argent si déjà payée ;
 * - jamais une vente de produit, jamais un manquant de serveuse ou de gérant.
 */
export const consignmentsOf = (data: Pick<Data, 'consignments'>): Consignment[] => data.consignments || [];

export const pendingConsignments = (data: Pick<Data, 'consignments'>, managerId?: string) =>
  consignmentsOf(data)
    .filter(c => c.status === 'pending' && (!managerId || c.managerId === managerId))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

/** Quantité consignée encore présente au comptoir pour un produit (tous gérants). */
export const consignedQuantity = (data: Pick<Data, 'consignments'>, productId: string) =>
  consignmentsOf(data).filter(c => c.productId === productId && c.status === 'pending')
    .reduce((sum, c) => sum + c.quantity, 0);

/** Historique d'une journée : consignées, retirées et annulées ce jour-là, plus les en attente. */
export function consignmentsForDay(data: Pick<Data, 'consignments'>, date: string, managerId?: string) {
  const all = consignmentsOf(data).filter(c => !managerId || c.managerId === managerId);
  const byTime = (a: Consignment, b: Consignment) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  return {
    created: all.filter(c => c.date === date).sort(byTime),
    withdrawn: all.filter(c => c.withdrawnOn === date)
      .sort((a, b) => (a.withdrawnAt || '').localeCompare(b.withdrawnAt || '') || a.id.localeCompare(b.id)),
    cancelled: all.filter(c => c.cancelledOn === date).sort(byTime),
    pending: pendingConsignments(data, managerId),
  };
}

export interface FamilyAmounts { sobebra: number; other: number; total: number }
const emptyAmounts = (): FamilyAmounts => ({ sobebra: 0, other: 0, total: 0 });
function addAmount(target: FamilyAmounts, c: Consignment) {
  if (c.family === 'sobebra') target.sobebra += c.amount; else target.other += c.amount;
  target.total += c.amount;
}

/**
 * Valeur des consignations dont l'argent est déclaré dans le point d'un
 * gérant pour une date : consignations payées créées ce jour-là et
 * consignations à payer retirées (donc payées) ce jour-là. Cette valeur est
 * déjà sortie de la responsabilité du gérant par l'écriture « consignment » :
 * la validation du point (day.finalize) la retranche de la déduction de
 * marchandise pour ne jamais compter deux fois.
 */
export function consignmentDeclaredValue(data: Pick<Data, 'consignments'>, managerId: string, date: string): FamilyAmounts {
  const total = emptyAmounts();
  for (const c of consignmentsOf(data)) {
    if (c.managerId !== managerId || c.status === 'cancelled') continue;
    if ((c.paid && c.date === date) || (!c.paid && c.withdrawnOn === date)) addAmount(total, c);
  }
  return total;
}

/** Pool consigné encore présent, séparé payé (hors responsabilité) / à payer (dedans). */
export function consignmentPool(data: Pick<Data, 'consignments'>, managerId?: string) {
  const paid = emptyAmounts(); const unpaid = emptyAmounts();
  let paidQuantity = 0; let unpaidQuantity = 0;
  for (const c of pendingConsignments(data, managerId)) {
    if (c.paid) { addAmount(paid, c); paidQuantity += c.quantity; }
    else { addAmount(unpaid, c); unpaidQuantity += c.quantity; }
  }
  return { paid, unpaid, paidQuantity, unpaidQuantity,
    total: paid.total + unpaid.total, quantity: paidQuantity + unpaidQuantity };
}

/** Mention de retrait demandée par le client : date, intéressé, serveuse du retrait. */
export function withdrawalMention(c: Consignment, employees: Employee[]): string {
  if (c.status !== 'withdrawn' || !c.withdrawnOn) return '';
  const employee = employees.find(e => e.id === c.withdrawnByEmployeeId);
  const time = c.withdrawnAt ? ` à ${dateLabel(c.withdrawnAt, { hour: '2-digit', minute: '2-digit' })}` : '';
  return `Retirée le ${dateLabel(c.withdrawnOn)}${time} par l’intéressé, servie par ${employee?.name || 'la serveuse du retrait'}`;
}

export const consignmentStatusLabel = (c: Consignment) =>
  c.status === 'pending' ? (c.paid ? 'En attente · déjà payée' : 'En attente · à payer au retrait')
    : c.status === 'withdrawn' ? 'Retirée' : 'Annulée';
