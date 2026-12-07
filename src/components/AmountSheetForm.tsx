import { useState } from 'react';
import { AlertCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { activeSheets, managerBalance } from '../lib/domain';
import { fcfa, today, uid } from '../lib/format';
import type { ClientCredit, Sheet } from '../types';
import { Button, ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';

const amount = { type: 'number', min: 0, max: 1000000000, step: 1, inputMode: 'numeric' } as const;
export function AmountSheetForm({ date, close, notify }: { date: string; close: () => void; notify: (message: string) => void }) {
  const { data, profile, profiles, execute } = useStore();
  const managers = profiles.filter(p => p.role === 'manager');
  const [managerId, setManagerId] = useState(profile?.role === 'manager' ? profile.id : managers[0]?.id || '');
  const [sheetDate, setSheetDate] = useState(date);
  const available = data.employees.filter(e => e.status === 'active' && !activeSheets(data, sheetDate).some(s => s.employeeId === e.id));
  const [employeeId, setEmployeeId] = useState(available[0]?.id || '');
  const [merchandiseValue, setMerchandiseValue] = useState(0);
  const [cash, setCash] = useState(0); const [momo, setMomo] = useState(0);
  const [expense, setExpense] = useState(0); const [expenseNote, setExpenseNote] = useState('');
  const [imported, setImported] = useState(''); const [note, setNote] = useState('');
  const [credits, setCredits] = useState<ClientCredit[]>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const credit = credits.reduce((sum, c) => sum + c.amount, 0);
  const shortage = merchandiseValue - cash - momo - expense - credit;
  const balance = managerBalance(data, managerId);
  const updateCredit = (index: number, change: Partial<ClientCredit>) => setCredits(rows => rows.map((c, i) => i === index ? { ...c, ...change } : c));
  return <Modal title="Nouvelle fiche journalière" description="Recopiez les montants de la fiche papier de la serveuse. Aucune bouteille à détailler." wide onClose={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault(); setBusy(true); setError('');
      try {
        if (data.calculationVersion !== 3) throw new Error('La mise à jour « saisie en montants » doit être installée dans la base.');
        const sheet: Sheet = { id: uid(), mode: 'amount', date: sheetDate, employeeId, managerId, merchandiseValue, importedValue: imported === '' ? null : Number(imported), lines: [], cash, momo, expense, expenseNote, credit, clientCredits: credits, client: '', deposit: 0, note, shortage, shortageBasis: 'amount', status: 'validated', createdAt: '' };
        const result = await execute({ type: 'sheet.create', payload: sheet });
        notify(result === 'queued' ? 'Fiche conservée en attente de synchronisation.' : 'Fiche enregistrée. Le manquant est imputé à la serveuse.'); close();
      } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <div className="form-grid">
          <Field label="Date de la fiche"><Input type="date" value={sheetDate} max={today()} required onChange={e => { setSheetDate(e.target.value); setEmployeeId(''); }} /></Field>
          <Field label="Serveuse"><Select value={employeeId} onChange={e => setEmployeeId(e.target.value)} required><option value="">Choisir une serveuse</option>{available.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</Select></Field>
        </div>
        {profile?.role === 'admin' && <Field label="Compte du gérant"><Select value={managerId} onChange={e => setManagerId(e.target.value)} required><option value="">Choisir le gérant</option>{managers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
        <div className="info-box"><ShieldCheck size={19} /><p>Marchandise encore disponible au comptoir : <strong>{fcfa(balance.merchandise)}</strong>. La fiche utilise cette valeur sans retirer de nouveau des boissons du stock central.</p></div>
        <div className="form-section-heading"><h3>Les montants de sa journée</h3><span>En FCFA</span></div>
        <Field label="Marchandise prise / vente totale" hint="Total des montants notés sur sa fiche papier : 1 000 + 1 500 = 2 500 FCFA."><Input {...amount} min={1} value={merchandiseValue} onChange={e => setMerchandiseValue(Number(e.target.value))} required /></Field>
        <div className="form-grid">
          <Field label="Cash remis"><Input {...amount} value={cash} onChange={e => setCash(Number(e.target.value))} required /></Field>
          <Field label="Mobile Money remis"><Input {...amount} value={momo} onChange={e => setMomo(Number(e.target.value))} required /></Field>
          <Field label="Dépenses justifiées"><Input {...amount} value={expense} onChange={e => setExpense(Number(e.target.value))} /></Field>
          <Field label="Justification des dépenses"><Input value={expenseNote} onChange={e => setExpenseNote(e.target.value)} minLength={3} required={expense > 0} placeholder="Ex. glaçons, avec justificatif" /></Field>
        </div>
        <Field label="Dont produits importés (facultatif)" hint="Un seul montant global si vous le connaissez. Laissez vide si cette répartition n’a pas été notée."><Input {...amount} max={merchandiseValue} value={imported} onChange={e => setImported(e.target.value)} placeholder="Non renseigné" /></Field>
        <div className="form-section-heading"><h3>Clients qui n’ont pas encore payé</h3><span>Total : {fcfa(credit)}</span></div>
        {credits.map((c, index) => <div className="credit-entry" key={index}>
          <div className="credit-entry-title"><strong>Client {index + 1}</strong><Button type="button" variant="ghost" icon={Trash2} onClick={() => setCredits(rows => rows.filter((_, i) => i !== index))}>Retirer</Button></div>
          <div className="form-grid"><Field label={`Nom du client ${index + 1}`}><Input value={c.client} onChange={e => updateCredit(index, { client: e.target.value })} required minLength={2} maxLength={150} /></Field><Field label={`Contact du client ${index + 1}`}><Input type="tel" value={c.contact} onChange={e => updateCredit(index, { contact: e.target.value })} maxLength={80} /></Field></div>
          <Field label={`Montant dû par le client ${index + 1}`}><Input {...amount} min={1} value={c.amount} onChange={e => updateCredit(index, { amount: Number(e.target.value) })} required /></Field>
        </div>)}
        <Button type="button" icon={Plus} variant="secondary" disabled={!data.settings.creditAllowed || credits.length >= 20} onClick={() => setCredits(c => [...c, { client: '', contact: '', amount: 0 }])}>Ajouter un client à crédit</Button>
        {!data.settings.creditAllowed && <p className="form-note">Les ventes à crédit sont désactivées par l’administrateur.</p>}
        <Field label="Rappel / observation"><Input value={note} onChange={e => setNote(e.target.value)} placeholder="Information à conserver pour la journée" /></Field>
        <div className={`calculation-result ${shortage > 0 ? 'has-shortage' : shortage < 0 ? 'invalid' : ''}`}><span><AlertCircle size={18} /><span>{shortage < 0 ? 'Excédent à corriger' : 'Manquant de la serveuse'}<small>Marchandise prise − cash − Momo − dépenses − dettes clients</small></span></span><strong>{fcfa(Math.abs(shortage))}</strong></div>
        <p className="form-note">Le manquant et chaque dette client alimentent le dossier de la serveuse. Les dépôts au promoteur sont saisis dans « Compte du gérant », sans les compter une seconde fois dans les ventes.</p>
        <ErrorMessage error={error} />
      </div><FormFooter busy={busy} onClose={close} label="Valider la fiche" />
    </form>
  </Modal>;
}
