import { useState } from 'react';
import { ShieldAlert, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { supabase } from '../lib/supabase';
import { Badge, Button, ErrorMessage, Field, Input, Modal, SectionTitle } from './ui';
import { busyProblem, demoProblem } from '../lib/action-feedback';

const CONFIRMATION = 'SUPPRIMER';

export function AdminReset({ notify }: { notify: (message: string) => void }) {
  const { profile, demo, online, pending, sync, needsAuthentication, busy } = useStore();
  const [opened, setOpened] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  if (profile?.role !== 'admin') return null;

  const problems = [
    demo && demoProblem,
    !online && { title: 'Connexion nécessaire', reason: 'La suppression de la base doit être confirmée par le serveur.', steps: ['Rétablissez Internet, synchronisez les opérations en attente, puis réessayez.'] },
    needsAuthentication && { title: 'Session à renouveler', reason: 'Votre session doit être active pour supprimer les données.', steps: ['Reconnectez-vous avec votre compte administrateur, puis réessayez.'] },
    pending.length > 0 && { title: 'Opérations à synchroniser', reason: `${pending.length} opération(s) attendent encore une confirmation sur cet appareil.`, steps: ['Synchronisez ou vérifiez les opérations en attente avant de supprimer la base.'], action: { label: 'Vérifier les opérations en attente', target: { modal: 'queue' as const } } },
    (busy || working) && busyProblem,
  ];

  const open = () => {
    setConfirmation(''); setError(''); setMessage('');
    setOpened(true);
  };

  const reset = async () => {
    setWorking(true); setError('');
    try {
      if (!supabase || demo) throw new Error('La suppression de la base est disponible uniquement sur le site connecté.');
      if (!online || needsAuthentication) throw new Error('Reconnectez-vous avec Internet pour supprimer les données.');
      if (pending.length) throw new Error('Synchronisez les opérations en attente avant de supprimer la base.');
      const { error: rpcError } = await supabase.rpc('admin_reset_data', { p_confirmation: confirmation });
      if (rpcError) {
        if (/admin_reset_data|schema cache|Could not find the function/i.test(rpcError.message)) {
          throw new Error('Installez la mise à jour SQL « suppression des données » dans Supabase avant d’utiliser ce bouton.');
        }
        throw new Error(rpcError.message);
      }
      await sync();
      setOpened(false); setConfirmation('');
      setMessage('Base vidée. Les comptes administrateur et les produits sont conservés ; le stock est remis à zéro.');
      notify('Base de données vidée : administrateurs et produits conservés.');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Suppression impossible.'); }
    finally { setWorking(false); }
  };

  return <>
    <section className="panel">
      <SectionTitle title="Supprimer les données de la base" description="Réinitialise l’établissement pour repartir sur des données propres. Cette action est définitive et réservée à l’administrateur." action={<ShieldAlert size={20} />} />
      {demo && <div className="panel-note"><Badge tone="orange">Démonstration locale</Badge><p>La suppression réelle de la base est disponible sur le site connecté à Supabase.</p></div>}
      {message && <div className="panel-note"><div className="success-box" role="status">{message}</div></div>}
      <div className="info-box" style={{ margin: '0 22px 22px' }}>
        <ShieldAlert size={20} />
        <div>
          <p><strong>Sera supprimé définitivement :</strong> fiches et ventes, personnel, dettes et remboursements, salaires et paie, sanctions et absences, inventaires et mouvements de stock, comptes du gérant, comptes non administrateur, journal d’activité et paramètres.</p>
          <p><strong>Sera conservé :</strong> tous les comptes administrateur et le catalogue des produits. Le stock physique et la réserve de chaque produit seront remis à zéro.</p>
        </div>
      </div>
      <div className="form-footer" style={{ padding: '0 22px 22px' }}>
        <Button variant="danger" icon={Trash2} blocked={problems} disabled={working} onClick={open}>Supprimer les données de la base</Button>
      </div>
    </section>
    {opened && <Modal title="Confirmer la suppression de la base" description="Cette opération efface toutes les données opérationnelles sans possibilité de retour." onClose={() => !working && setOpened(false)}>
      <form onSubmit={event => { event.preventDefault(); void reset(); }}>
        <div className="modal-body">
          <div className="info-box"><ShieldAlert size={20} /><p>Seuls les comptes administrateur et les produits seront conservés. Le stock de chaque produit sera remis à zéro. Demandez aux autres appareils de synchroniser puis de fermer leurs opérations avant de continuer.</p></div>
          <Field label={`Saisissez ${CONFIRMATION} pour confirmer`} hint="En majuscules, sans espace.">
            <Input value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" required />
          </Field>
          <ErrorMessage error={error} />
        </div>
        <div className="form-footer">
          <Button type="button" variant="secondary" disabled={working} onClick={() => setOpened(false)}>Annuler</Button>
          <Button type="submit" variant="danger" icon={Trash2} disabled={working} blocked={confirmation !== CONFIRMATION && { title: 'Confirmation requise', reason: `Saisissez exactement ${CONFIRMATION} pour confirmer la suppression.`, steps: [`Tapez ${CONFIRMATION} dans le champ de confirmation.`] }}>{working ? 'Suppression…' : 'Supprimer définitivement'}</Button>
        </div>
      </form>
    </Modal>}
  </>;
}
