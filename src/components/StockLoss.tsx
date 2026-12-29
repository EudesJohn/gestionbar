import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useStore } from '../store';
import { dateLabel, fcfa, shiftDate, today, uid } from '../lib/format';
import { formatQuantity, lossReasonLabels, lossSourceLabels, lossesInRange, lossTotals, stockBreakdown } from '../lib/stock-display';
import type { LossReason, LossSource } from '../types';
import { Badge, Button, ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';
import { QuantityInput } from './BottleStockPages';

/**
 * Rubrique « Casses et fuites » du point de la journée.
 * Déclaration indépendante, avant validation du point : ni la serveuse ni le
 * gérant ne sont débités ; le stock baisse à la source déclarée.
 */
export function LossSection({ date, managerId, notify, readOnly = false }: {
  date: string; managerId?: string; notify: (text: string) => void; readOnly?: boolean;
}) {
  const { data, profile, profiles } = useStore();
  const [open, setOpen] = useState(false);
  const losses = lossesInRange(data, date, date)
    .filter(m => !managerId || m.lossSource === 'reserve' || m.managerId === managerId);
  const totals = lossTotals(losses);
  const week = lossTotals(lossesInRange(data, shiftDate(date, -6), date));
  const frequent = profile?.role === 'admin' && (week.count >= 3 || week.saleAmount >= 50000);
  const managerName = (id?: string) => profiles.find(p => p.id === id)?.name || (id === profile?.id ? profile?.name || 'Gérant' : 'Gérant');
  const installed = data.lossVersion === 1;
  return <section className="loss-section" aria-label="Casses et fuites">
    <h3>Casses et fuites</h3>
    <p className="form-note">Déclarez ici les bouteilles cassées ou les fuites du jour, avant de valider le point.
      Ni la serveuse ni le gérant ne sont débités : ne les incluez pas dans les manquants.
      Le stock baisse à la source déclarée (réserve ou comptoir).</p>
    {!installed && <p className="loss-alert">La rubrique « casses et fuites » n’est pas encore installée dans la base.
      L’administrateur doit exécuter le fichier SQL complet, puis actualiser l’application avant toute déclaration.</p>}
    {frequent && <p className="loss-alert"><strong>Pertes fréquentes ou élevées :</strong> {week.count} déclaration(s) sur les 7 derniers jours,
      valeur de vente {fcfa(week.saleAmount)}. Vérifiez les causes avec l’équipe.</p>}
    {losses.length ? <div className="loss-list">{losses.map(m => {
      const product = data.products.find(p => p.id === m.productId);
      return <div className="detail-line" key={m.id}>
        <span><strong>{product?.name || 'Produit archivé'}</strong> · {product ? formatQuantity(product, Math.abs(m.quantity)) : Math.abs(m.quantity)}
          {' '}· {m.lossReason ? lossReasonLabels[m.lossReason] : ''} · {m.lossSource ? lossSourceLabels[m.lossSource] : ''}
          {m.lossSource === 'counter' && <> · {managerName(m.managerId)}</>}
          <small className="cell-note">{m.note}{profile?.role === 'admin' && m.costAmount !== undefined ? ` · valeur d’achat ${fcfa(m.costAmount)}` : ''}</small></span>
        <span>{fcfa(m.saleAmount || 0)}<small className="cell-note">valeur de vente, hors ventes</small></span>
      </div>;
    })}
      <div className="detail-line"><strong>Total du jour</strong><span>{totals.quantity} bouteille(s) / unité(s) · {fcfa(totals.saleAmount)} en valeur de vente
        {profile?.role === 'admin' ? ` · ${fcfa(totals.costAmount)} en valeur d’achat` : ''}</span></div>
    </div> : <p className="form-note">Aucune casse ni fuite déclarée pour le {dateLabel(date)}.</p>}
    {readOnly
      ? <p className="form-note">Point validé ou journée clôturée : les casses et fuites de cette journée ne peuvent plus être déclarées ici.</p>
      : <Button type="button" variant="secondary" icon={Plus}
          blocked={!installed ? { title: 'Casses et fuites à installer', reason: 'La base ne dispose pas encore de la mise à jour « casses et fuites ».', steps: ['Demandez à l’administrateur d’exécuter le fichier SQL complet dans Supabase, puis actualisez l’application.'] } : undefined}
          onClick={() => setOpen(true)}>Déclarer une casse ou une fuite</Button>}
    {open && <LossForm date={date} managerId={managerId} close={() => setOpen(false)} notify={notify} />}
  </section>;
}

function LossForm({ date, managerId, close, notify }: {
  date: string; managerId?: string; close: () => void; notify: (text: string) => void;
}) {
  const { data, profile, profiles, execute } = useStore();
  const admin = profile?.role === 'admin';
  const managers = [...new Map([...profiles, ...(profile ? [profile] : [])].map(p => [p.id, p])).values()]
    .filter(p => p.role === 'manager' || p.id === profile?.id);
  const [productId, setProductId] = useState(data.products[0]?.id || '');
  const product = data.products.find(p => p.id === productId);
  const [quantity, setQuantity] = useState(0);
  const [reason, setReason] = useState<LossReason>('casse');
  const [source, setSource] = useState<LossSource>(admin ? 'reserve' : 'counter');
  const [counterManagerId, setCounterManagerId] = useState(managerId || (admin ? managers[0]?.id || '' : profile?.id || ''));
  const [note, setNote] = useState('');
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const breakdown = product ? stockBreakdown(product, data.reserveVersion) : null;
  const duplicate = lossesInRange(data, date, date).some(m => m.productId === productId && m.lossReason === reason && m.lossSource === source);
  return <Modal title="Déclarer une casse ou une fuite"
    description="Le stock baisse à la source déclarée. Ni la serveuse ni le gérant ne sont débités, et ce n’est ni une vente ni un manquant."
    onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        if (duplicate && !confirmDuplicate) throw new Error('Une déclaration semblable existe déjà aujourd’hui pour ce produit. Cochez la confirmation si ce n’est pas un doublon.');
        const result = await execute({ type: 'stock.loss', payload: {
          id: uid(), productId, quantity, reason, source, date, note,
          managerId: source === 'counter' ? counterManagerId : undefined,
        } });
        notify(result === 'queued' ? 'Casse ou fuite conservée en attente de synchronisation.' : 'Casse ou fuite déclarée. Le stock est mis à jour, sans débit pour la serveuse ni le gérant.');
        close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Produit concerné"><Select value={productId} required onChange={e => { setProductId(e.target.value); setQuantity(0); }}>
          {data.products.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </Select></Field>
        {product && breakdown && <p className="form-note">
          <strong>Disponible en réserve : {breakdown.available === null ? 'réserve à compter' : formatQuantity(product, breakdown.available)}</strong>
          {breakdown.badge && <> <Badge tone={breakdown.badge === 'Réserve vide' ? 'red' : 'orange'}>{breakdown.badge}</Badge></>}
          <br />Confié au comptoir : {breakdown.counter === null ? 'répartition non suivie' : formatQuantity(product, breakdown.counter)}
          <br />Total physique : {formatQuantity(product, breakdown.total)}
          {breakdown.available !== null && breakdown.counter !== null && <> ({breakdown.available} + {breakdown.counter} = {breakdown.total})</>}
        </p>}
        {product && <QuantityInput product={product} value={quantity} label="Quantité cassée ou perdue" onChange={setQuantity} />}
        <Field label="Motif"><Select value={reason} onChange={e => setReason(e.target.value as LossReason)}>
          <option value="casse">Casse</option><option value="fuite">Fuite</option>
        </Select></Field>
        <Field label="Où la perte a-t-elle eu lieu ?"><Select value={source} onChange={e => setSource(e.target.value as LossSource)}>
          <option value="counter">Au comptoir (marchandise confiée au gérant)</option>
          <option value="reserve" disabled={!admin}>En réserve{admin ? '' : ' — réservé à l’administrateur'}</option>
        </Select></Field>
        {source === 'counter' && admin && <Field label="Gérant dont le comptoir a subi la perte">
          <Select value={counterManagerId} required onChange={e => setCounterManagerId(e.target.value)}>
            {managers.map(p => <option value={p.id} key={p.id}>{p.name}{p.id === profile?.id ? ' · mon compte' : ''}</option>)}
          </Select></Field>}
        <Field label="Précision (facultatif)"><Input value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="Ex. : casier tombé pendant le service" /></Field>
        {duplicate && <label className="checkbox-label"><input type="checkbox" checked={confirmDuplicate}
          onChange={e => setConfirmDuplicate(e.target.checked)} />
          Une déclaration semblable existe déjà aujourd’hui pour ce produit : je confirme qu’il ne s’agit pas d’un doublon.</label>}
        <p className="form-note">Date de la perte : {dateLabel(date)}{date !== today() ? ' (date du point en cours)' : ''}.
          Ne déclarez que des bouteilles pleines réellement perdues, pas les bouteilles vides.</p>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy} onClose={close} label="Déclarer la perte" />
    </form>
  </Modal>;
}
