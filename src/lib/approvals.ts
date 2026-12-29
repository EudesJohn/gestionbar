import type { ApprovalFields, ApprovalStatus, Consignment, Data, Movement } from '../types';

/**
 * Approbation administrateur des casses/fuites et des boissons consignées
 * enregistrées par le gérant (voir ApprovalFields dans src/types.ts).
 * Effets provisoires immédiats à l'enregistrement, affichés « en attente
 * d'approbation » ; approbation = statut seul ; rejet = annulation propre
 * et complète des effets, motif obligatoire, historique conservé.
 * Sans le champ (anciens enregistrements), tout est traité comme approuvé.
 */
export const approvalOf = (record: ApprovalFields): ApprovalStatus =>
  record.approvalStatus || 'approved';

export const approvalPending = (record: ApprovalFields) => approvalOf(record) === 'pending';
export const approvalRejected = (record: ApprovalFields) => approvalOf(record) === 'rejected';

export const approvalLabels: Record<ApprovalStatus, string> = {
  pending: 'En attente d’approbation',
  approved: 'Approuvée',
  rejected: 'Rejetée',
};

/** Texte d'état complet, avec le motif de rejet quand il existe. */
export function approvalText(record: ApprovalFields): string {
  const status = approvalOf(record);
  if (status === 'pending') return 'En attente d’approbation de l’administrateur';
  if (status === 'rejected') {
    return `Rejetée par l’administrateur${record.decisionReason ? ` · ${record.decisionReason}` : ''}`;
  }
  return 'Approuvée par l’administrateur';
}

/** Casses/fuites en attente de décision (toutes dates, plus anciennes d'abord). */
export const pendingLossApprovals = (data: Pick<Data, 'movements'>, managerId?: string): Movement[] =>
  data.movements
    .filter(m => m.type === 'loss' && approvalPending(m) && (!managerId || m.managerId === managerId))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.recordedAt || '').localeCompare(b.recordedAt || '') || a.id.localeCompare(b.id));

/** Consignations en attente de décision, encore présentes au comptoir. */
export const pendingConsignmentApprovals = (data: Pick<Data, 'consignments'>, managerId?: string): Consignment[] =>
  (data.consignments || [])
    .filter(c => c.status === 'pending' && approvalPending(c) && (!managerId || c.managerId === managerId))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

export const pendingApprovalCount = (data: Pick<Data, 'movements' | 'consignments'>, managerId?: string) =>
  pendingLossApprovals(data, managerId).length + pendingConsignmentApprovals(data, managerId).length;
