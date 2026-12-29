import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { useStore } from '../store';
import { dateLabel, fcfa } from '../lib/format';
import { approvalLabels, approvalOf, approvalPending, approvalText,
  pendingConsignmentApprovals, pendingLossApprovals } from '../lib/approvals';
import { formatQuantity, lossReasonLabels, lossSourceLabels } from '../lib/stock-display';
import type { ApprovalFields, Consignment, Movement } from '../types';
import { Badge, Button, ErrorMessage, Field, FormFooter, Input, Modal } from './ui';

/**
 * Approbation par l'administrateur, après constatation, des casses/fuites
 * et des boissons consignées enregistrées par le gérant. Le gérant voit le
 * statut de ses enregistrements ; l'administrateur voit la file d'attente
 * et décide : Approuver, ou Rejeter avec motif obligatoire.
 */
export function ApprovalBadge({ record }: { record: ApprovalFields }) {
  const status = approvalOf(record);
  return <Badge tone={status === 'pending' ? 'orange' : status === 'rejected' ? 'red' : 'green'}>
    {approvalLabels[status]}
  </Badge>;
}

type DecisionTarget =
  | { kind: 'loss'; movement: Movement }
  | { kind: 'consignment'; consignment: Consignment };

/** Boutons de décision, administrateur uniquement, enregistrement en attente. */
export function ApprovalActions({ target, notify }: {
  target: DecisionTarget; notify: (text: string) => void;
}) {
  const { data, profile, execute } = useStore();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const record = target.kind === 'loss' ? target.movement : target.consignment;
  if (profile?.role !== 'admin' || data.approvalVersion !== 1 || !approvalPending(record)) return null;
  if (target.kind === 'consignment' && target.consignment.status !== 'pending') return null;
  const approve = async () => {
    setBusy(true); setError('');
    try {
      const result = await execute(target.kind === 'loss'
        ? { type: 'stock.loss.decide', payload: { id: target.movement.id, decision: 'approved' } }
        : { type: 'consignment.decide', payload: { id: target.consignment.id, decision: 'approved' } });
      notify(result === 'queued'
        ? 'Approbation conservée en attente de synchronisation.'
        : target.kind === 'loss'
          ? 'Casse ou fuite approuvée. Le stock et le compte du gérant restent tels qu’enregistrés.'
          : 'Consignation approuvée. Le client pourra retirer ses boissons.');
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  };
  return <span className="page-actions">
    <Button type="button" variant="secondary" icon={Check} disabled={busy} onClick={() => void approve()}>
      Approuver
    </Button>
    <Button type="button" variant="ghost" icon={X} disabled={busy} onClick={() => setRejecting(true)}>
      Rejeter
    </Button>
    {error && <ErrorMessage error={error} />}
    {rejecting && <RejectForm target={target} close={() => setRejecting(false)} notify={notify} />}
  </span>;
}

function RejectForm({ target, close, notify }: {
  target: DecisionTarget; close: () => void; notify: (text: string) => void;
}) {
  const { data, execute } = useStore();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const productId = target.kind === 'loss' ? target.movement.productId : target.consignment.productId;
  const product = data.products.find(p => p.id === productId);
  const quantity = target.kind === 'loss' ? Math.abs(target.movement.quantity) : target.consignment.quantity;
  const description = target.kind === 'loss'
    ? `${product?.name || 'Produit'} · ${product ? formatQuantity(product, quantity) : quantity} · ${target.movement.lossReason ? lossReasonLabels[target.movement.lossReason] : ''} ${target.movement.lossSource ? `(${lossSourceLabels[target.movement.lossSource].toLowerCase()})` : ''} du ${dateLabel(target.movement.date)}. Le stock sera restauré${target.movement.lossSource === 'counter' ? ' et la valeur rendue au compte du gérant' : ''}. La déclaration restera visible, rejetée avec votre motif.`
    : `${product?.name || 'Produit'} · ${product ? formatQuantity(product, quantity) : quantity} pour ${target.consignment.clientName}, consignées le ${dateLabel(target.consignment.date)}${target.consignment.paid ? `, déjà payées (${fcfa(target.consignment.amount)})` : ', à payer au retrait'}. Les bouteilles reviendront au stock disponible du comptoir${target.consignment.paid ? ', la valeur sera rendue au compte du gérant et retirée du point : pensez à rembourser le client' : ''}. La consignation restera visible, rejetée avec votre motif.`;
  return <Modal title={target.kind === 'loss' ? 'Rejeter cette casse ou fuite' : 'Rejeter cette consignation'}
    description={description} onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute(target.kind === 'loss'
          ? { type: 'stock.loss.decide', payload: { id: target.movement.id, decision: 'rejected', reason } }
          : { type: 'consignment.decide', payload: { id: target.consignment.id, decision: 'rejected', reason } });
        notify(result === 'queued'
          ? 'Rejet conservé en attente de synchronisation.'
          : target.kind === 'loss'
            ? 'Casse ou fuite rejetée : stock restauré, déclaration conservée avec le motif.'
            : 'Consignation rejetée : bouteilles revenues au stock disponible, déclaration conservée avec le motif.');
        close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Motif du rejet (obligatoire, visible par le gérant)">
          <Input value={reason} minLength={3} maxLength={500} required
            onChange={e => setReason(e.target.value)}
            placeholder="Ex. : bouteilles retrouvées au comptoir, rien de cassé" />
        </Field>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy} onClose={close} label="Confirmer le rejet" />
    </form>
  </Modal>;
}

/**
 * File d'attente des approbations : l'administrateur y décide après
 * constatation ; le gérant y voit ses enregistrements en attente.
 */
export function ApprovalQueue({ notify }: { notify: (text: string) => void }) {
  const { data, profile, profiles } = useStore();
  if (data.approvalVersion !== 1 || !profile || profile.role === 'pending') return null;
  const admin = profile.role === 'admin';
  const managerId = admin ? undefined : profile.id;
  const losses = pendingLossApprovals(data, managerId);
  const consignments = pendingConsignmentApprovals(data, managerId);
  if (!losses.length && !consignments.length) return null;
  const personName = (id?: string) =>
    profiles.find(p => p.id === id)?.name || (id === profile.id ? profile.name : 'Gérant');
  const employeeName = (id?: string) => data.employees.find(e => e.id === id)?.name || 'Serveuse archivée';
  return <section className="loss-section" aria-label="En attente d’approbation">
    <h3>{admin
      ? `En attente de votre approbation (${losses.length + consignments.length})`
      : `Vos enregistrements en attente d’approbation (${losses.length + consignments.length})`}</h3>
    <p className="form-note">{admin
      ? 'Le gérant a enregistré ces casses, fuites et consignations. Le stock, son compte et l’argent du point sont déjà à jour, à titre provisoire. Après constatation, approuvez, ou rejetez avec un motif : tout sera alors annulé proprement.'
      : 'L’administrateur doit encore constater et approuver ces enregistrements. Le stock et votre compte sont déjà à jour, à titre provisoire. Le retrait des boissons consignées sera possible après son approbation.'}</p>
    <div className="loss-list">
      {losses.map(m => {
        const product = data.products.find(p => p.id === m.productId);
        return <div className="detail-line" key={m.id}>
          <span><strong>{product?.name || 'Produit archivé'}</strong>
            {' '}· {product ? formatQuantity(product, Math.abs(m.quantity)) : Math.abs(m.quantity)}
            {' '}· {m.lossReason ? lossReasonLabels[m.lossReason] : ''}
            {' '}· {m.lossSource ? lossSourceLabels[m.lossSource] : ''}
            {' '}· {dateLabel(m.date)} · enregistré par {personName(m.createdBy)}
            <small className="cell-note">{m.note} · {approvalText(m)}</small>
            <ApprovalActions target={{ kind: 'loss', movement: m }} notify={notify} />
          </span>
          <span>{fcfa(m.saleAmount || 0)}<small className="cell-note">valeur de vente, hors ventes</small>
            <ApprovalBadge record={m} /></span>
        </div>;
      })}
      {consignments.map(c => {
        const product = data.products.find(p => p.id === c.productId);
        return <div className="detail-line" key={c.id}>
          <span><strong>{product?.name || 'Produit archivé'}</strong>
            {' '}· {product ? formatQuantity(product, c.quantity) : c.quantity}
            {' '}· pour <strong>{c.clientName}</strong>
            {' '}· servie par {employeeName(c.employeeId)}
            {' '}· consignée le {dateLabel(c.date)} · enregistrée par {personName(c.createdBy)}
            <small className="cell-note">{c.paid ? 'Déjà payée, argent dans le point du jour' : 'À payer au retrait'}
              {' '}· {approvalText(c)} · retrait après approbation</small>
            <ApprovalActions target={{ kind: 'consignment', consignment: c }} notify={notify} />
          </span>
          <span>{fcfa(c.amount)}<small className="cell-note">{c.paid ? 'déjà payée' : 'à payer au retrait'}</small>
            <ApprovalBadge record={c} /></span>
        </div>;
      })}
    </div>
  </section>;
}
