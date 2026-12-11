import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useStore } from '../store';
import { managerBalance, managerFamilyBalance } from '../lib/domain';
import { fcfa, today, uid } from '../lib/format';
import { employedOn } from '../lib/attendance';
import { closedDayProblem, managerStockProblems } from '../lib/action-feedback';
import { ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';

export function AmountSheetForm({ date, close, notify }: { date: string; close: () => void; notify: (message: string) => void }) {
  const { data, profile, execute } = useStore();
  const [sheetDate, setSheetDate] = useState(date);
  const available = data.employees.filter(e => employedOn(e, sheetDate) && !data.attendance?.some(a=>a.employeeId===e.id&&a.date===sheetDate&&a.status!=='worked') && !data.sheets.some(s => s.status === 'validated' && s.date === sheetDate && s.employeeId === e.id && s.managerId === profile?.id && s.collectionStatus !== 'pending'));
  const [employeeId, setEmployeeId] = useState(available[0]?.id || '');
  const [sobebraValue, setSobebraValue] = useState(0); const [otherValue, setOtherValue] = useState(0);
  const [unclassifiedValue, setUnclassifiedValue] = useState(0);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const balance = managerBalance(data, profile?.id || '');
  const families=managerFamilyBalance(data,profile?.id||'');const familyRequired=data.dailyControlVersion===1;const merchandiseValue=familyRequired?sobebraValue+otherValue:unclassifiedValue;
  const stockProblems = profile ? managerStockProblems(data, profile, merchandiseValue, profile.role === 'admin', familyRequired ? otherValue : undefined, familyRequired) : [];
  return <Modal title="Nouvelle fiche journalière" description="Indiquez la valeur des produits pris dans chaque famille." onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute({ type: 'sheet.issue', payload: { id: uid(), date: sheetDate, employeeId, merchandiseValue, ...(familyRequired?{sobebraValue,otherValue}:{}) } });
        notify(result === 'queued' ? 'Prise de produits conservée en attente de synchronisation.' : 'Produits pris enregistrés. L’argent rapporté sera saisi dans le point de la journée.'); close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Date de la fiche"><Input type="date" value={sheetDate} max={today()} required onChange={e => { setSheetDate(e.target.value); setEmployeeId(''); }} /></Field>
        <Field label="Serveuse"><Select value={employeeId} onChange={e => setEmployeeId(e.target.value)} required><option value="">Choisir une serveuse</option>{available.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</Select></Field>
        {familyRequired?<div className="form-grid"><Field label="Sobebra pris (FCFA)" hint={`Disponible : ${fcfa(families.sobebra)}`}><Input type="number" min={0} max={families.sobebra} step={1} inputMode="numeric" value={sobebraValue} onChange={e => setSobebraValue(Number(e.target.value))} required /></Field><Field label="Autres produits pris (FCFA)" hint={`Disponible : ${fcfa(families.other)}`}><Input type="number" min={0} max={families.other} step={1} inputMode="numeric" value={otherValue} onChange={e => setOtherValue(Number(e.target.value))} required /></Field></div>:<Field label="Montant total des produits pris (FCFA)" hint="Exemple : 1 000 + 1 500 = 2 500 FCFA."><Input type="number" min={1} max={balance.merchandise} step={1} inputMode="numeric" value={unclassifiedValue} onChange={e => setUnclassifiedValue(Number(e.target.value))} required /></Field>}
        <div className="calculation-result"><span>Total de marchandise prise</span><strong>{fcfa(merchandiseValue)}</strong></div>
        <div className="info-box"><ShieldCheck size={19} /><p>Gérant de cette fiche : <strong>{profile?.name}</strong>. Total disponible : <strong>{fcfa(balance.merchandise)}</strong>. Indiquez les valeurs réellement prises dans chaque famille.</p></div>
        <p className="form-note">L’argent rapporté, les dépenses et les crédits seront renseignés pour chaque serveuse dans <strong>Point de la journée</strong>. Le manquant sera calculé à ce moment-là.</p>
        <ErrorMessage error={error} />
      </div><FormFooter busy={busy} blocked={[...stockProblems, data.closures.some(point => point.date === sheetDate) && closedDayProblem(sheetDate), merchandiseValue <= 0 && { title: 'Montant à renseigner', reason: 'La valeur des produits pris doit être supérieure à zéro.', steps: ['Indiquez la valeur des produits réellement pris dans les champs de marchandise.'] }, !available.length && { title: 'Aucune serveuse disponible', reason: 'Aucune serveuse ne peut recevoir une prise à cette date.', steps: ['Vérifiez la date, les points déjà enregistrés et les présences. Si une embauche manque, faites-la approuver dans « Personnel ».'], action: { label: 'Vérifier le personnel', target: { page: 'team' } } }]} onClose={close} label="Enregistrer les produits pris" />
    </form>
  </Modal>;
}
