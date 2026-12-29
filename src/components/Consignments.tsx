import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useStore } from '../store';
import { dateLabel, fcfa, today, uid } from '../lib/format';
import { custodyValue } from '../lib/business';
import { consignedQuantity, consignmentStatusLabel, consignmentsForDay, withdrawalMention } from '../lib/consignments';
import { formatQuantity, stockBreakdown } from '../lib/stock-display';
import { approvalPending, approvalRejected, approvalText } from '../lib/approvals';
import { ApprovalActions, ApprovalBadge } from './Approvals';
import type { Consignment } from '../types';
import { Badge, Button, ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';
import { QuantityInput } from './BottleStockPages';

/**
 * Rubrique « Boissons consignées » du point de la journée (et du stock).
 * Le client laisse ses bouteilles au comptoir, au nom de la serveuse qui le
 * sert ; au retrait, la mention indique la date et la serveuse du retrait.
 * Historique du jour + consignations encore en attente, toutes dates.
 */
export function ConsignmentSection({ date, managerId, notify, readOnly = false }: {
  date: string; managerId?: string; notify: (text: string) => void; readOnly?: boolean;
}) {
  const { data, profile } = useStore();
  const [creating, setCreating] = useState(false);
  const [withdrawing, setWithdrawing] = useState<Consignment | null>(null);
  const [cancelling, setCancelling] = useState<Consignment | null>(null);
  if (data.consignmentVersion !== 1) {
    return <section className="loss-section" aria-label="Boissons consignées">
      <h3>Boissons consignées</h3>
      <p className="form-note">Actualisez l’application ou reconnectez-vous pour continuer.</p>
    </section>;
  }
  const day = consignmentsForDay(data, date, managerId);
  const employeeName = (id?: string) => data.employees.find(e => e.id === id)?.name || 'Serveuse archivée';
  const row = (c: Consignment, actions = false) => {
    const product = data.products.find(p => p.id === c.productId);
    return <div className="detail-line" key={c.id}>
      <span><strong>{product?.name || 'Produit archivé'}</strong>
        {' '}· {product ? formatQuantity(product, c.quantity) : c.quantity}
        {' '}· pour <strong>{c.clientName}</strong>
        {' '}· servie par {employeeName(c.employeeId)}
        {' '}· consignée le {dateLabel(c.date)} à {dateLabel(c.createdAt, { hour: '2-digit', minute: '2-digit' })}
        <small className="cell-note">
          {c.status === 'withdrawn' ? withdrawalMention(c, data.employees)
            : c.status === 'cancelled' ? `Annulée le ${c.cancelledOn ? dateLabel(c.cancelledOn) : ''}${c.cancellationReason ? ` · ${c.cancellationReason}` : ''}`
            : c.paid ? 'En attente de retrait · déjà payée, aucun argent au retrait'
            : 'En attente de retrait · à payer au retrait'}
          {c.note ? ` · ${c.note}` : ''}
          {' '}· {approvalText(c)}
          {approvalPending(c) && c.status === 'pending' ? ' · retrait après approbation' : ''}
        </small>
        <ApprovalActions target={{ kind: 'consignment', consignment: c }} notify={notify} />
        {actions && <span className="page-actions">
          {approvalPending(c)
            ? <span className="form-note">Retrait possible après l’approbation de l’administrateur.</span>
            : <Button type="button" variant="secondary" onClick={() => setWithdrawing(c)}>Retirer</Button>}
          {!c.paid && !approvalRejected(c) && <Button type="button" variant="ghost" onClick={() => setCancelling(c)}>Annuler la consignation</Button>}
        </span>}
      </span>
      <span>{fcfa(c.amount)}<small className="cell-note">{consignmentStatusLabel(c)}</small>
        <ApprovalBadge record={c} />
        <Badge tone={c.status === 'pending' ? (c.paid ? 'blue' : 'orange') : c.status === 'withdrawn' ? 'green' : 'gray'}>
          {c.status === 'pending' ? 'En attente' : c.status === 'withdrawn' ? 'Retirée' : 'Annulée'}
        </Badge></span>
    </div>;
  };
  return <section className="loss-section" aria-label="Boissons consignées">
    <h3>Boissons consignées</h3>
    <p className="form-note">Bouteilles laissées au comptoir au nom du client, avec le nom de la serveuse.
      Elles sont mises de côté : plus disponibles à la vente, mais toujours présentes au bar.
      Déjà payées, l’argent entre dans le cash ou le Momo de la serveuse au point du jour ;
      à payer, le client paie au retrait. Au retrait, la mention indique la date et la serveuse qui sert le client.
      {profile?.role === 'manager'
        ? ' Votre consignation est en attente d’approbation de l’administrateur : le retrait sera possible après son approbation.'
        : ' Les consignations du gérant attendent votre approbation, après constatation : le retrait suit votre approbation.'}</p>
    <h4>Historique du {dateLabel(date)}</h4>
    {day.created.length || day.withdrawn.length || day.cancelled.length
      ? <div className="loss-list">
          {day.created.map(c => row(c))}
          {day.withdrawn.filter(c => c.date !== date).map(c => row(c))}
          {day.cancelled.filter(c => c.date !== date).map(c => row(c))}
        </div>
      : <p className="form-note">Aucune boisson consignée, retirée ou annulée le {dateLabel(date)}.</p>}
    <h4>Encore en attente de retrait{day.pending.length ? ` (${day.pending.length})` : ''}</h4>
    {day.pending.length
      ? <div className="loss-list">{day.pending.map(c => row(c, true))}</div>
      : <p className="form-note">Aucune boisson consignée en attente.</p>}
    {readOnly
      ? <p className="form-note">Point validé ou journée clôturée : une nouvelle consignation payée se déclare à la prochaine journée de service. Le retrait des boissons déjà payées reste possible ci-dessus.</p>
      : <Button type="button" variant="secondary" icon={Plus}
          onClick={() => setCreating(true)}>Consigner des boissons</Button>}
    {creating && <ConsignmentForm date={date} managerId={managerId} close={() => setCreating(false)} notify={notify} />}
    {withdrawing && <WithdrawForm consignment={withdrawing} close={() => setWithdrawing(null)} notify={notify} />}
    {cancelling && <CancelForm consignment={cancelling} close={() => setCancelling(null)} notify={notify} />}
  </section>;
}

function activeEmployees(data: ReturnType<typeof useStore>['data']) {
  return data.employees.filter(e => e.status === 'active' && (!e.approvalStatus || e.approvalStatus === 'approved'));
}

function ConsignmentForm({ date, managerId, close, notify }: {
  date: string; managerId?: string; close: () => void; notify: (text: string) => void;
}) {
  const { data, profile, profiles, execute } = useStore();
  const admin = profile?.role === 'admin';
  const managers = [...new Map([...profiles, ...(profile ? [profile] : [])].map(p => [p.id, p])).values()]
    .filter(p => p.role === 'manager' || p.id === profile?.id);
  const employees = activeEmployees(data);
  const [productId, setProductId] = useState(data.products[0]?.id || '');
  const product = data.products.find(p => p.id === productId);
  const [quantity, setQuantity] = useState(0);
  const [clientName, setClientName] = useState('');
  const [employeeId, setEmployeeId] = useState(employees[0]?.id || '');
  const [paid, setPaid] = useState(true);
  const [counterManagerId, setCounterManagerId] = useState(managerId || profile?.id || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const breakdown = product ? stockBreakdown(product, data.reserveVersion, consignedQuantity(data, product.id)) : null;
  const amount = product && quantity > 0 ? custodyValue(product, quantity) : 0;
  return <Modal title="Consigner des boissons"
    description="Les bouteilles restent au comptoir, au nom du client. Elles ne sont plus disponibles à la vente jusqu’au retrait."
    onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute({ type: 'consignment.create', payload: {
          id: uid(), productId, quantity, clientName, employeeId, date, paid, note,
          managerId: admin ? counterManagerId : undefined,
        } });
        notify(result === 'queued' ? 'Consignation conservée en attente de synchronisation.'
          : !admin ? `Boissons consignées, en attente d’approbation de l’administrateur : le retrait sera possible après son approbation.${paid ? ' Pensez à inclure cet argent dans le cash ou le Momo de la serveuse au point du jour.' : ''}`
          : paid ? 'Boissons consignées et déjà payées. Pensez à inclure cet argent dans le cash ou le Momo de la serveuse au point du jour.'
          : 'Boissons consignées, à payer au retrait.');
        close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Produit consigné"><Select value={productId} required onChange={e => { setProductId(e.target.value); setQuantity(0); }}>
          {data.products.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </Select></Field>
        {product && breakdown && <p className="form-note">
          <strong>Disponible au comptoir : {breakdown.counterAvailable === null ? 'réserve à compter' : formatQuantity(product, breakdown.counterAvailable)}</strong>
          <br />Confié au comptoir : {breakdown.counter === null ? 'répartition non suivie' : formatQuantity(product, breakdown.counter)}
          {breakdown.consigned > 0 && <> · dont déjà consignées : {formatQuantity(product, breakdown.consigned)}</>}
          <br />Disponible en réserve : {breakdown.available === null ? 'réserve à compter' : formatQuantity(product, breakdown.available)}
          {' '}· Total physique : {formatQuantity(product, breakdown.total)}
        </p>}
        {product && <QuantityInput product={product} value={quantity} label="Quantité consignée" onChange={setQuantity} />}
        <Field label="Nom du client"><Input value={clientName} minLength={2} maxLength={150} required
          onChange={e => setClientName(e.target.value)} placeholder="Ex. : M. Koffi" /></Field>
        <Field label="Serveuse qui sert ce client"><Select value={employeeId} required onChange={e => setEmployeeId(e.target.value)}>
          {employees.map(e => <option value={e.id} key={e.id}>{e.name}</option>)}
        </Select></Field>
        <Field label="Paiement"><Select value={paid ? 'paid' : 'unpaid'} onChange={e => setPaid(e.target.value === 'paid')}>
          <option value="paid">Déjà payée par le client</option>
          <option value="unpaid">À payer au retrait</option>
        </Select></Field>
        {admin && <Field label="Comptoir qui garde les boissons">
          <Select value={counterManagerId} required onChange={e => setCounterManagerId(e.target.value)}>
            {managers.map(p => <option value={p.id} key={p.id}>{p.name}{p.id === profile?.id ? ' · mon compte' : ''}</option>)}
          </Select></Field>}
        <Field label="Précision (facultatif)"><Input value={note} maxLength={500} onChange={e => setNote(e.target.value)}
          placeholder="Ex. : casier entamé, revient demain" /></Field>
        {amount > 0 && <div className="calculation-result">
          <span>{paid ? 'Montant déjà payé, à inclure dans le cash ou le Momo de la serveuse au point du jour'
            : 'Montant que le client paiera au retrait'}</span>
          <strong>{fcfa(amount)}</strong></div>}
        <p className="form-note">Date de la consignation : {dateLabel(date)}{date !== today() ? ' (date du point en cours)' : ''}.
          Enregistrez la consignation avant le point de la serveuse si le client a déjà payé.</p>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy} onClose={close} label="Consigner" />
    </form>
  </Modal>;
}

function WithdrawForm({ consignment, close, notify }: {
  consignment: Consignment; close: () => void; notify: (text: string) => void;
}) {
  const { data, execute } = useStore();
  const employees = activeEmployees(data);
  const product = data.products.find(p => p.id === consignment.productId);
  const [employeeId, setEmployeeId] = useState(
    employees.some(e => e.id === consignment.employeeId) ? consignment.employeeId : employees[0]?.id || '');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const employee = employees.find(e => e.id === employeeId);
  return <Modal title="Retrait de boissons consignées"
    description={`${product?.name || 'Produit'} · ${product ? formatQuantity(product, consignment.quantity) : consignment.quantity} pour ${consignment.clientName}, consignées le ${dateLabel(consignment.date)}.`}
    onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute({ type: 'consignment.withdraw',
          payload: { id: consignment.id, employeeId, date: today() } });
        notify(result === 'queued' ? 'Retrait conservé en attente de synchronisation.'
          : consignment.paid ? 'Retrait enregistré. Aucun argent à encaisser : déjà payée.'
          : `Retrait enregistré. Pensez à inclure ${fcfa(consignment.amount)} dans le cash ou le Momo de la serveuse au point du jour.`);
        close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        {consignment.paid
          ? <p className="success-box">Déjà payée le {dateLabel(consignment.date)} : aucun argent à encaisser au retrait.</p>
          : <div className="calculation-result"><span>Montant à payer par {consignment.clientName} au retrait,
              à inclure dans le cash ou le Momo de la serveuse au point du jour</span>
              <strong>{fcfa(consignment.amount)}</strong></div>}
        <Field label="Serveuse qui sert le client au retrait"><Select value={employeeId} required onChange={e => setEmployeeId(e.target.value)}>
          {employees.map(e => <option value={e.id} key={e.id}>{e.name}</option>)}
        </Select></Field>
        <p className="form-note">Mention enregistrée : « Retirée le {dateLabel(today())} par l’intéressé,
          servie par {employee?.name || '…'} ». La consignation sera soldée et ne pourra pas être retirée une deuxième fois.</p>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy} onClose={close} label="Confirmer le retrait" />
    </form>
  </Modal>;
}

function CancelForm({ consignment, close, notify }: {
  consignment: Consignment; close: () => void; notify: (text: string) => void;
}) {
  const { data, execute } = useStore();
  const product = data.products.find(p => p.id === consignment.productId);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title="Annuler cette consignation"
    description={`${product?.name || 'Produit'} pour ${consignment.clientName}, à payer au retrait. Les bouteilles reviendront au stock disponible du comptoir, sans argent.`}
    onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute({ type: 'consignment.cancel',
          payload: { id: consignment.id, date: today(), reason } });
        notify(result === 'queued' ? 'Annulation conservée en attente de synchronisation.' : 'Consignation annulée. Les bouteilles sont de nouveau disponibles au comptoir.');
        close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Motif de l’annulation"><Input value={reason} minLength={3} maxLength={500} required
          onChange={e => setReason(e.target.value)} placeholder="Ex. : client reparti avec ses bouteilles" /></Field>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy} onClose={close} label="Confirmer l’annulation" />
    </form>
  </Modal>;
}
