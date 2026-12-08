import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useStore } from '../store';
import { managerBalance } from '../lib/domain';
import { fcfa, today, uid } from '../lib/format';
import { ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';

export function AmountSheetForm({ date, close, notify }: { date: string; close: () => void; notify: (message: string) => void }) {
  const { data, profile, execute } = useStore();
  const [sheetDate, setSheetDate] = useState(date);
  const available = data.employees.filter(e => e.hiredOn <= sheetDate && (!e.departedOn || e.departedOn >= sheetDate) && !data.sheets.some(s => s.status === 'validated' && s.date === sheetDate && s.employeeId === e.id && s.managerId === profile?.id && s.collectionStatus !== 'pending'));
  const [employeeId, setEmployeeId] = useState(available[0]?.id || '');
  const [merchandiseValue, setMerchandiseValue] = useState(0);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const balance = managerBalance(data, profile?.id || '');
  return <Modal title="Nouvelle fiche journalière" description="Enregistrez la serveuse et le montant total des produits qu’elle a pris." onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute({ type: 'sheet.issue', payload: { id: uid(), date: sheetDate, employeeId, merchandiseValue } });
        notify(result === 'queued' ? 'Prise de produits conservée en attente de synchronisation.' : 'Produits pris enregistrés. L’argent rapporté sera saisi dans le point de la journée.'); close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Date de la fiche"><Input type="date" value={sheetDate} max={today()} required onChange={e => { setSheetDate(e.target.value); setEmployeeId(''); }} /></Field>
        <Field label="Serveuse"><Select value={employeeId} onChange={e => setEmployeeId(e.target.value)} required><option value="">Choisir une serveuse</option>{available.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</Select></Field>
        <Field label="Montant total des produits pris (FCFA)" hint="Exemple : 1 000 + 1 500 = 2 500 FCFA."><Input type="number" min={1} max={1_000_000_000} step={1} inputMode="numeric" value={merchandiseValue} onChange={e => setMerchandiseValue(Number(e.target.value))} required /></Field>
        <div className="info-box"><ShieldCheck size={19} /><p>Gérant de cette fiche : <strong>{profile?.name}</strong>. Marchandise disponible sur votre compte : <strong>{fcfa(balance.merchandise)}</strong>.</p></div>
        <p className="form-note">L’argent rapporté, les dépenses et les crédits seront renseignés pour chaque serveuse dans <strong>Point de la journée</strong>. Le manquant sera calculé à ce moment-là.</p>
        <ErrorMessage error={error} />
      </div><FormFooter busy={busy} onClose={close} label="Enregistrer les produits pris" />
    </form>
  </Modal>;
}
