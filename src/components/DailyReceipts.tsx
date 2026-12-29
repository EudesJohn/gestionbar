import { useState } from 'react';
import { Check, Download, Plus } from 'lucide-react';
import { useStore } from '../store';
import { attendanceLabels, isRestDay } from '../lib/attendance';
import { dailyReceiptProgress } from '../lib/daily-receipts';
import { activeSheets, summary } from '../lib/domain';
import { dateLabel, fcfa, today, uid } from '../lib/format';
import { exportDailyReceipt } from '../lib/daily-receipt-export';
import type { AttendanceStatus, ClientCredit } from '../types';
import { Badge, Button, ErrorMessage, Field, FormFooter, Input, Modal, Select } from './ui';
import { DailyPointForm } from './DailyPointForm';
import { LossSection } from './StockLoss';
import { ConsignmentSection } from './Consignments';
import { consignmentDeclaredValue } from '../lib/consignments';
import { busyProblem, closedDayProblem, creditProblems, managerStockProblems } from '../lib/action-feedback';
import type { ActionProblem } from '../lib/action-feedback';

const amounts = { type: 'number', min: 0, max: 1_000_000_000, step: 1, inputMode: 'numeric' } as const;
type Props = { date: string; close: () => void; notify: (text: string) => void };

export function DailyEmployeeForm({ date, close, notify }: Props) {
  const { data, profile, execute, busy: synchronizing } = useStore();
  const [entryDate, setEntryDate] = useState(date);
  const available = dailyReceiptProgress(data, entryDate).filter(row => !row.complete);
  const [employeeId, setEmployeeId] = useState(available[0]?.employee.id || '');
  const saved = data.attendance?.find(a => a.date === entryDate && a.employeeId === employeeId);
  const [choice, setChoice] = useState<AttendanceStatus | ''>('');
  const selected = data.employees.find(e => e.id === employeeId) || available.find(row => row.employee.id === employeeId)?.employee;
  const restDay = !!selected && isRestDay(selected, entryDate);
  const hasValidated = !!employeeId && data.sheets.some(sheet => sheet.employeeId === employeeId && sheet.date === entryDate && sheet.status === 'validated');
  const allowedStatuses: AttendanceStatus[] = restDay ? (hasValidated ? ['worked'] : ['rest']) : ['worked', 'absent'];
  const status = saved?.status || (restDay ? (hasValidated ? 'worked' : 'rest') : choice);
  const [cash, setCash] = useState(0), [momo, setMomo] = useState(0), [shortage, setShortage] = useState(0);
  const [clients, setClients] = useState<ClientCredit[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [finish, setFinish] = useState(false);
  const credits = clients.reduce((n, client) => n + client.amount, 0);
  if (finish) return <DailyReceiptPoint date={entryDate} close={close} notify={notify} />;
  const reset = () => { setChoice(''); setCash(0); setMomo(0); setShortage(0); setClients([]); setError(''); };
  return <Modal title="Point d’une serveuse" description="À la fin de son service, recopiez les montants de son papier." onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        if (!status) throw new Error('Choisissez la situation de cette serveuse.');
        const result = await execute({ type: 'day.employee', payload: { id: uid(), date: entryDate, employeeId, status,
          cash: status === 'worked' ? cash : 0, momo: status === 'worked' ? momo : 0, shortage: status === 'worked' ? shortage : 0, clientCredits: status === 'worked' ? clients : [] } });
        notify(result === 'queued' ? 'Point conservé sur cet appareil, en attente de synchronisation.' : 'Point de la serveuse enregistré.');
        const next = available.find(row => row.employee.id !== employeeId);
        reset(); setEmployeeId(next?.employee.id || '');
        if (!next) setFinish(true);
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <Field label="Date du point"><Input type="date" value={entryDate} min={data.dailyReceiptStartsOn} max={today()} required onChange={e => { setEntryDate(e.target.value); setEmployeeId(''); reset(); }} /></Field>
        <p className="form-note">{available.length} serveuse(s) encore à renseigner · Gérant : {profile?.name}</p>
        {available.length ? <>
          <Field label="Serveuse"><Select value={employeeId} onChange={e => { setEmployeeId(e.target.value); reset(); }} required><option value="">Choisir une serveuse</option>{available.map(row => <option key={row.employee.id} value={row.employee.id}>{row.employee.name}</option>)}</Select></Field>
          <Field label="Situation de la serveuse"><Select value={status} onChange={e => setChoice(e.target.value as AttendanceStatus)} disabled={!!saved} blocked={{ title: 'Présence déjà enregistrée', reason: 'La situation de cette serveuse a déjà été enregistrée pour cette date.', steps: ['Conservez cette situation pour terminer son point. Pour la corriger, demandez à l’administrateur de vérifier le point de cette journée.'] }} required><option value="">Choisir une situation</option>{Object.entries(attendanceLabels).filter(([value]) => saved ? value === saved.status : allowedStatuses.includes(value as AttendanceStatus)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></Field>
          {restDay && !saved && status === 'rest' && <div className="info-box">Jour de repos bloquant : {selected?.name} est en repos obligatoire ce jour-là. Aucune absence ni prise ne peut être enregistrée.</div>}
          {restDay && hasValidated && <div className="info-box">Fiche déjà validée ce jour de repos : « A travaillé » est conservé pour cette journée.</div>}
          {selected && !restDay && !saved && <p className="form-note">Jour de repos habituel de {selected.name} : {['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][selected.restDay]}. Le repos ne peut pas être choisi aujourd’hui.</p>}
          {status === 'worked' && <>
            <div className="form-grid"><Field label="Cash remis (FCFA)"><Input key={`${entryDate}:${employeeId}:cash`} {...amounts} value={cash} onChange={e => setCash(Number(e.target.value))} required /></Field><Field label="Momo remis (FCFA)"><Input key={`${entryDate}:${employeeId}:momo`} {...amounts} value={momo} onChange={e => setMomo(Number(e.target.value))} required /></Field></div>
            <Field label="Manquant (FCFA)" hint="Indiquez 0 s’il n’y a aucun manquant. Ce montant sera pris en compte dans la paie."><Input key={`${entryDate}:${employeeId}:shortage`} {...amounts} value={shortage} onChange={e => setShortage(Number(e.target.value))} required /></Field>
            {clients.map((client, index) => <section className="panel secondary-section" key={index}><h3>Dette client {index + 1}</h3>
              <Field label={`Nom du client ${index + 1}`}><Input value={client.client} minLength={2} maxLength={150} onChange={e => setClients(rows => rows.map((row, i) => i === index ? { ...row, client: e.target.value } : row))} required /></Field>
              <Field label={`Numéro du client ${index + 1}`}><Input type="tel" value={client.contact} minLength={3} maxLength={80} onChange={e => setClients(rows => rows.map((row, i) => i === index ? { ...row, contact: e.target.value } : row))} required /></Field>
              <Field label={`Montant dû par le client ${index + 1} (FCFA)`}><Input {...amounts} min={1} value={client.amount} onChange={e => setClients(rows => rows.map((row, i) => i === index ? { ...row, amount: Number(e.target.value) } : row))} required /></Field>
              <Button type="button" variant="ghost" onClick={() => setClients(rows => rows.filter((_, i) => i !== index))}>Retirer cette dette client</Button>
            </section>)}
            <Button type="button" variant="secondary" icon={Plus} blocked={creditProblems(data.settings.creditAllowed, clients.length, profile?.role === 'admin')} onClick={() => setClients(rows => [...rows, { client: '', contact: '', amount: 0 }])}>Ajouter une dette client</Button>
            <p className="form-note">La dette reste à la charge du client. Le nom de la serveuse sert au suivi ; cette dette n’est pas retenue sur son salaire.</p>
            <div className="calculation-result"><span>Total déclaré<small>Cash + Momo + manquant + dettes clients</small></span><strong>{fcfa(cash + momo + shortage + credits)}</strong></div>
          </>}
          {status === 'absent' && <div className="info-box">N’a pas travaillé : 1 000 FCFA seront déduits de sa paie pour cette journée.</div>}
          {status === 'rest' && <div className="info-box">Repos hebdomadaire payé : jour de repos bloquant, un seul jour de repos par semaine au jour habituel de cette serveuse.</div>}
        </> : <p className="success-box"><Check size={18} /> Toutes les serveuses sont renseignées pour cette journée.</p>}
        <ErrorMessage error={error} />
      </div>
      {available.length ? <FormFooter busy={busy || synchronizing} blocked={[data.closures.some(point => point.date === entryDate) && closedDayProblem(entryDate), data.dailyManagerPoints?.some(point => point.date === entryDate && point.managerId === profile?.id) && { title: 'Point du compte déjà validé', reason: 'Les montants de votre compte sont verrouillés pour cette journée.', steps: ['Consultez le point enregistré et demandez à l’administrateur une régularisation si nécessaire.'], action: { label: 'Consulter le point', target: { modal: 'closure', date: entryDate } } }]} onClose={close} label="Enregistrer et passer à la suivante" /> : <div className="form-footer"><Button type="button" onClick={() => setFinish(true)}>Terminer le point de la journée</Button></div>}
    </form>
  </Modal>;
}

export function DailyReceiptPoint({ date, close, notify, initialManagerId }: Props & { initialManagerId?: string }) {
  const { data, profile, profiles, execute, busy: synchronizing } = useStore();
  const [selectedManagerId, setManagerId] = useState(initialManagerId || '');
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [products, setProducts] = useState(false);
  const progress = dailyReceiptProgress(data, date);
  const missing = progress.filter(row => !row.complete);
  const daySheets = activeSheets(data, date).filter(sheet => sheet.entrySource === 'daily_receipt');
  const managerId = profile?.role === 'manager' ? profile.id : selectedManagerId
    || (daySheets.some(sheet => sheet.managerId === profile?.id) ? profile?.id : daySheets[0]?.managerId) || profile?.id || '';
  const point = data.dailyManagerPoints?.find(p => p.date === date && p.managerId === managerId);
  const sheets = daySheets.filter(s => s.managerId === managerId);
  const totals = summary(sheets);
  const total = totals.sales;
  const otherValue = point?.other ?? Number(other);
  const managers = [...new Map([...activeSheets(data, date).flatMap(s => s.managerId ? [{ id: s.managerId, name: 'Gérant', role: 'manager' as const }] : []), ...profiles, ...(profile ? [profile] : [])].map(p => [p.id, p])).values()].filter(p => p.role !== 'pending');
  const stockProblems = point ? [] : managerStockProblems(data, managers.find(manager => manager.id === managerId) || { id: managerId, name: profile?.name || 'Gérant' }, total, profile?.role === 'admin', other === '' ? undefined : Number(other));
  const stockError = stockProblems.map(problem => problem.reason).join(' ');
  const blockers: ActionProblem[] = [
    ...stockProblems,
    ...(missing.length ? [{ title: 'Points individuels incomplets', reason: `Il reste à renseigner : ${missing.map(row => row.employee.name).join(', ')}.`, steps: ['Enregistrez le point, le repos ou l’absence de chaque serveuse avant de valider la journée.'], action: { label: 'Renseigner les serveuses manquantes', target: { modal: 'sheet' as const, date } } }] : []),
    ...(other === '' ? [{ title: 'Montant des autres produits manquant', reason: 'La valeur des autres produits vendus doit être indiquée.', steps: ['Renseignez « Autres produits vendus (FCFA) ». Saisissez 0 s’il n’y en a pas.'] }] : !Number.isSafeInteger(Number(other)) || Number(other) < 0 || Number(other) > total ? [{ title: 'Répartition à corriger', reason: `Le montant des autres produits doit être un entier compris entre 0 et ${fcfa(total)}.`, steps: ['Corrigez le champ « Autres produits vendus (FCFA) » selon le comptage réel. Sobebra est calculé par différence.'] }] : []),
    ...(!sheets.length && daySheets.length ? [{ title: 'Points sur un autre compte', reason: 'Les points de cette journée sont enregistrés sur un autre compte.', steps: ['Dans « Compte du gérant », sélectionnez le compte qui indique des points, puis vérifiez ses montants.'] }] : []),
  ];
  const rows = progress.map(row => ({ ...row, totals: summary(row.sheets.filter(s => s.managerId === managerId && s.entrySource === 'daily_receipt')) }));
  const download = async () => {
    setBusy(true); setError('');
    try {
      await exportDailyReceipt(data, date, managers.find(p => p.id === managerId)!, profile?.role === 'admin');
      notify('La fiche journalière PDF a été téléchargée.');
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  };
  if (products) return <DailyPointForm date={date} close={close} notify={notify} />;
  return <Modal title="Point de la journée" description={dateLabel(date)} onClose={() => !busy && close()} wide>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        if (other === '') throw new Error('Indiquez le montant des autres produits, même s’il vaut 0.');
        const result = await execute({ type: 'day.finalize', payload: { id: uid(), date, managerId, other: Number(other), note } });
        notify(result === 'queued' ? 'Point conservé en attente de synchronisation.' : 'Point de la journée enregistré. Les soldes Sobebra et Autres produits sont mis à jour.');
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        {profile?.role === 'admin' && <Field label="Compte du gérant"><Select value={managerId} onChange={e => { setManagerId(e.target.value); setOther(''); }}>{managers.map(p => <option key={p.id} value={p.id}>{p.name}{p.id === profile.id ? ' · mon compte' : ''} · {daySheets.filter(sheet => sheet.managerId === p.id).length} point(s)</option>)}</Select></Field>}
        <p className="form-note">Compte consulté : <strong>{managers.find(p => p.id === managerId)?.name || profile?.name}</strong> · {sheets.length} point(s) de serveuse pour cette date.</p>
        {profile?.role === 'admin' && !sheets.length && daySheets.length > 0 && <p className="stock-quantity-notice">Les points de cette journée sont enregistrés sur un autre compte. Sélectionnez le compte qui indique des points dans « Compte du gérant ».</p>}
        <p className="form-note">{progress.length - missing.length} / {progress.length} serveuses renseignées. Chaque serveuse doit avoir un point, un repos ou une absence.</p>
        <div className="table-scroll"><table><thead><tr><th>Serveuse</th><th>Situation</th><th>Cash remis</th><th>Momo</th><th>Manquant</th><th>Dettes clients</th><th>Total déclaré</th></tr></thead><tbody>{rows.map(row => <tr key={row.employee.id}><td>{row.employee.name}</td><td>{row.attendance ? attendanceLabels[row.attendance.status] : 'À renseigner'}{!row.complete && <Badge tone="orange">Incomplet</Badge>}</td><td>{fcfa(row.totals.cash)}</td><td>{fcfa(row.totals.momo)}</td><td>{fcfa(row.totals.shortage)}</td><td>{fcfa(row.totals.credit)}</td><td>{fcfa(row.totals.sales)}</td></tr>)}</tbody><tfoot><tr><td>TOTAL</td><td /><td>{fcfa(totals.cash)}</td><td>{fcfa(totals.momo)}</td><td>{fcfa(totals.shortage)}</td><td>{fcfa(totals.credit)}</td><td>{fcfa(total)}</td></tr></tfoot></table></div>
        {missing.length > 0 && <p className="form-error" role="alert">À renseigner : {missing.map(row => row.employee.name).join(', ')}. Utilisez « Enregistrer le point d’une serveuse ».</p>}
        <ErrorMessage error={stockError} problems={stockProblems} />
        <LossSection date={date} managerId={managerId} notify={notify} readOnly={!!point || data.closures.some(c => c.date === date)} />
        <ConsignmentSection date={date} managerId={managerId} notify={notify} readOnly={!!point || data.closures.some(c => c.date === date)} />
        {!point && consignmentDeclaredValue(data, managerId, date).total > 0 && <p className="info-box">Boissons consignées payées ce jour : {fcfa(consignmentDeclaredValue(data, managerId, date).total)}.
          Cet argent doit être dans le cash ou le Momo de la serveuse concernée et dans la répartition Sobebra / autres produits, selon la famille du produit consigné.
          Il ne sera pas déduit une deuxième fois de la marchandise du gérant à la validation.</p>}
        {point ? <div className="success-box"><Check size={18} /> Point de ce gérant validé. Les montants sont verrouillés.</div> : <Field label="Autres produits vendus (FCFA)" hint="Après le comptage, indiquez la valeur des autres produits vendus. Mettez 0 s’il n’y en a pas."><Input {...amounts} max={total} value={other} onChange={e => setOther(e.target.value)} required /></Field>}
        <div className="mini-totals"><span>Sobebra<strong>{fcfa(total - otherValue)}</strong></span><span>Autres produits<strong>{fcfa(otherValue)}</strong></span><span>Total de la journée<strong>{fcfa(total)}</strong></span></div>
        <p className="form-note">La répartition conserve le total et les sommes remises en cash et Momo. À la validation, elle diminue les deux comptes de marchandises du gérant.</p>
        {!point && <Field label="Observation"><Input value={note} maxLength={1000} onChange={e => setNote(e.target.value)} /></Field>}
        {point && data.closures.some(c => c.date === date && !c.productTotals?.length) && <Button type="button" variant="ghost" onClick={() => setProducts(true)}>Compléter les quantités vendues par produit</Button>}
        <ErrorMessage error={error} />
      </div>
      <div className="form-footer"><Button type="button" variant="secondary" onClick={close}>Fermer</Button>{point ? <Button type="button" icon={Download} disabled={busy} onClick={() => void download()}>Fiche journalière PDF</Button> : <Button type="submit" blocked={busy || synchronizing ? busyProblem : blockers}>Valider le point de la journée</Button>}</div>
    </form>
  </Modal>;
}
