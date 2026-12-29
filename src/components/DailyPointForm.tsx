import { useState } from 'react';
import { AlertCircle, Send, ShieldCheck } from 'lucide-react';
import { useStore } from '../store';
import { activeSheets, prepareDailyProductTotals, receivedValue, summary } from '../lib/domain';
import { attendanceLabels, attendanceRequired, attendanceRoster, isRestDay, weekStart } from '../lib/attendance';
import { dateLabel, fcfa } from '../lib/format';
import { recap } from '../lib/exports';
import type { AttendanceStatus, Sheet, SheetCollection } from '../types';
import { Button, Empty, ErrorMessage, Field, Input, Modal, Select } from './ui';
import { busyProblem, creditProblems, problemsOf } from '../lib/action-feedback';
import { useActionFeedback } from './ActionFeedback';
import { LossSection } from './StockLoss';
import { ConsignmentSection } from './Consignments';

const amounts = { type: 'number', min: 0, max: 1_000_000_000, step: 1, inputMode: 'numeric' } as const;
type AttendanceChoice = AttendanceStatus | '';

export function DailyPointForm({ date, close, notify }: { date: string; close: () => void; notify: (text: string) => void }) {
  const explain = useActionFeedback();
  const { data, profile, profiles, execute, busy: synchronizing } = useStore();
  const sheets = activeSheets(data, date);
  const existing = data.closures.find(c => c.date === date);
  const controlled = attendanceRequired(data, date);
  const roster = controlled ? attendanceRoster(data, date) : [];
  const groups = new Map<string, Sheet[]>();
  for (const sheet of sheets) {
    if (profile?.role !== 'admin' && sheet.managerId !== profile?.id) continue;
    const key = `${sheet.employeeId}:${sheet.managerId || 'historical'}`;
    groups.set(key, [...(groups.get(key) || []), sheet]);
  }
  const [collections, setCollections] = useState<Record<string, SheetCollection>>(() => Object.fromEntries([...groups].map(([key, rows]) => {
    const source = rows.some(s => s.collectionStatus === 'pending') ? rows.filter(s => s.collectionStatus === 'pending') : rows;
    const totals = summary(source);
    return [key, { employeeId: rows[0].employeeId, managerId: rows[0].managerId, cash: totals.cash, momo: totals.momo, expense: totals.expense, expenseNote: source.map(s => s.expenseNote).filter(Boolean).join(' ; '), clientCredits: source.flatMap(s => s.clientCredits || []).length ? source.flatMap(s => s.clientCredits || []) : [] }];
  })));
  const [attendance, setAttendance] = useState<Record<string, AttendanceChoice>>(() => {
    const saved = (data.attendance || []).filter(row => row.date === date).map(row => [row.employeeId, row.status] as const);
    const defaults = roster.flatMap(employee => {
      if (saved.some(([id]) => id === employee.id) || !isRestDay(employee, date)) return [];
      const hasTake = sheets.some(sheet => sheet.employeeId === employee.id);
      return [[employee.id, hasTake ? 'worked' : 'rest'] as const];
    });
    return Object.fromEntries([...saved, ...defaults]);
  });
  const [note, setNote] = useState('');
  const [includeProducts, setIncludeProducts] = useState(false);
  const [counts, setCounts] = useState(() => data.products.map(p => ({ productId: p.id, sold: sheets.flatMap(s => s.lines).filter(l => l.productId === p.id).reduce((n, l) => n + l.sold, 0), casesSold: sheets.flatMap(s => s.lines).filter(l => l.productId === p.id).reduce((n, l) => n + (l.casesSold || 0), 0) })));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const update = (key: string, changes: Partial<SheetCollection>) => setCollections(old => ({ ...old, [key]: { ...old[key], ...changes } }));
  const rows = [...groups].map(([key, takes]) => {
    const value = collections[key];
    const pending = takes.filter(s => s.collectionStatus === 'pending');
    const taken = (pending.length ? pending : takes).reduce((n, s) => n + receivedValue(s), 0);
    const credit = value.clientCredits.reduce((n, c) => n + c.amount, 0);
    return { key, takes, pending, value, taken, credit, shortage: taken - value.cash - value.momo - value.expense - credit, employee: data.employees.find(e => e.id === value.employeeId)! };
  });
  const total = rows.reduce((sum, r) => ({ taken: sum.taken + r.taken, cash: sum.cash + r.value.cash, momo: sum.momo + r.value.momo, expense: sum.expense + r.value.expense, credit: sum.credit + r.credit, shortage: sum.shortage + (r.pending.length ? Math.max(0, r.shortage) : r.takes.reduce((n, s) => n + s.shortage, 0)) }), { taken: 0, cash: 0, momo: 0, expense: 0, credit: 0, shortage: 0 });
  const otherPending = sheets.some(s => s.collectionStatus === 'pending' && profile?.role !== 'admin' && s.managerId !== profile?.id);
  const productReport = includeProducts ? prepareDailyProductTotals(data, sheets, counts) : undefined;
  const missingAttendance = roster.filter(employee => !attendance[employee.id]);
  const restConflicts = roster.filter(employee => attendance[employee.id] === 'rest' && (data.attendance || []).some(row => row.employeeId === employee.id && row.date !== date && row.status === 'rest' && weekStart(row.date) === weekStart(date)));
  const blockers = problemsOf([
    !rows.length && !controlled && { title: 'Aucune prise enregistrée', reason: 'Votre compte n’a aucune prise à pointer pour cette date.', steps: ['Enregistrez les produits réellement pris par les serveuses avant de faire le point.'], action: { label: 'Enregistrer une prise', target: { modal: 'sheet', date } } },
    rows.some(row => row.pending.length && row.shortage < 0) && { title: 'Montants à rapprocher', reason: `Les montants rapportés ou justifiés dépassent la marchandise prise pour : ${rows.filter(row => row.pending.length && row.shortage < 0).map(row => row.employee.name).join(', ')}.`, steps: ['Vérifiez les champs cash, Momo, dépenses et crédits de ces serveuses, puis corrigez l’excédent affiché.'] },
    !!productReport?.error && { title: 'Rapport produits incohérent', reason: productReport.error, steps: ['Vérifiez les quantités vendues et les casiers : le total des produits doit correspondre au total des fiches.'] },
    missingAttendance.length > 0 && { title: 'Présences incomplètes', reason: `La situation reste à renseigner pour : ${missingAttendance.map(employee => employee.name).join(', ')}.`, steps: ['Dans « Présence de l’équipe », choisissez une situation pour chaque personne.'] },
    restConflicts.length > 0 && { title: 'Repos hebdomadaire déjà utilisé', reason: `Un repos a déjà été enregistré cette semaine pour : ${restConflicts.map(employee => employee.name).join(', ')}.`, steps: ['Vérifiez les jours déjà pointés, puis choisissez la situation réelle de cette journée.'] },
    otherPending && !rows.some(row => row.pending.length) && { title: 'Prises d’un autre gérant', reason: 'Les prises restant à pointer appartiennent à un autre compte.', steps: ['Demandez au gérant concerné de terminer son point, ou à l’administrateur de vérifier les prises.'] },
  ]);
  const attendancePayload = roster.flatMap(employee => attendance[employee.id] ? [{ employeeId: employee.id, status: attendance[employee.id] as AttendanceStatus }] : []);

  return <Modal title="Point de la journée" description={`${dateLabel(date)} · toutes les prises sont additionnées par serveuse`} onClose={() => !busy && close()} wide>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const result = await execute(existing ? { type: 'day.products', payload: { date, productTotals: counts } } : { type: 'day.close', payload: { date, note, collections: rows.filter(r => r.pending.length).map(r => ({ ...r.value, clientCredits: r.value.clientCredits.filter(c => c.amount > 0) })), ...(controlled ? { attendance: attendancePayload } : {}), ...(includeProducts ? { productTotals: counts } : {}) } });
        notify(result === 'queued' ? 'Point conservé en attente de synchronisation.' : existing ? 'Rapport quotidien des produits enregistré.' : otherPending ? 'Votre point est enregistré. La journée sera clôturée après les points des autres gérants.' : 'Point de la journée enregistré. Les fiches et les montants sont maintenant verrouillés.'); close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        {controlled && <section className="panel secondary-section" aria-labelledby="attendance-heading">
          <div className="form-section-heading"><h3 id="attendance-heading">Présence de l’équipe</h3><span>{roster.length} personne(s) à renseigner</span></div>
          <p className="form-note">Choisissez une situation pour chaque employée. Le jour de repos habituel est bloquant : repos obligatoire, aucune absence ni fiche ce jour-là. Une journée de repos est limitée à une fois par semaine (lundi–dimanche).</p>
          <div className="employee-grid">
            {roster.map(employee => {
              const hasTake = sheets.some(sheet => sheet.employeeId === employee.id);
              const saved = (data.attendance || []).some(row => row.employeeId === employee.id && row.date === date);
              const restDay = isRestDay(employee, date);
              const repeatRest = attendance[employee.id] === 'rest' && (data.attendance || []).some(row => row.employeeId === employee.id && row.date !== date && row.status === 'rest' && weekStart(row.date) === weekStart(date));
              const allowed: AttendanceStatus[] = restDay ? (hasTake ? ['worked'] : ['rest']) : ['worked', 'absent'];
              const options = (Object.entries(attendanceLabels) as [AttendanceStatus, string][]).filter(([status]) => saved ? status === attendance[employee.id] : allowed.includes(status));
              return <article className="employee-card" key={employee.id}>
                <div className="employee-card-top"><strong>{employee.name}</strong>{saved && <span className="badge badge-green">Enregistré</span>}</div>
                <Field label={`Situation de ${employee.name}`}>
                  <Select value={attendance[employee.id] || ''} disabled={saved || !!existing} blocked={{ title: 'Situation verrouillée', reason: 'La présence de cette journée a déjà été enregistrée.', steps: ['Consultez le point et demandez à l’administrateur une régularisation si cette situation est incorrecte.'] }} required={!saved && !existing} onChange={event => {
                    if (hasTake && event.target.value !== 'worked') { explain(`Situation de ${employee.name}`, [{ title: 'Produits déjà pris', reason: 'Une prise de produits existe pour cette serveuse à cette date.', steps: ['Sélectionnez « A travaillé » pour terminer ses prises. Si la prise est erronée, faites-la corriger avant de déclarer un repos ou une absence.'] }], event.currentTarget); return; }
                    setAttendance(current => ({ ...current, [employee.id]: event.target.value as AttendanceChoice }));
                  }}>
                    <option value="">Choisir une situation</option>
                    {options.map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                  </Select>
                </Field>
                {restDay && !hasTake && <p className="form-note"><AlertCircle size={15} /> Jour de repos bloquant : repos obligatoire pour {employee.name}.</p>}
                {restDay && hasTake && <p className="form-note orange-text"><AlertCircle size={15} /> Fiche déjà validée ce jour de repos : « A travaillé » est conservé pour cette journée.</p>}
                {!restDay && <p className="form-note">Jour de repos habituel : {['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][employee.restDay]}. Le repos ne peut pas être choisi aujourd’hui.</p>}
                {attendance[employee.id] === 'absent' && <p className="form-note orange-text"><AlertCircle size={15} /> Absence : une retenue fixe de 1 000 FCFA sera appliquée sur la paie.</p>}
                {attendance[employee.id] === 'rest' && <p className={`form-note ${repeatRest ? 'orange-text' : ''}`}>{repeatRest ? 'Un jour de repos est déjà enregistré pour cette semaine.' : 'Repos hebdomadaire.'}</p>}
                {attendance[employee.id] === 'worked' && !hasTake && <p className="form-note">Aucune prise de produit : 0 FCFA en cash et Momo. Aucun chiffre de vente ni manquant ne sera créé.</p>}
                {hasTake && <p className="form-note">Une prise existe pour cette journée : sélectionnez « A travaillé ».</p>}
              </article>;
            })}
          </div>
          {!!missingAttendance.length && <p className="form-error" role="alert">Situation à renseigner : {missingAttendance.map(employee => employee.name).join(', ')}.</p>}
          {!!restConflicts.length && <p className="form-error" role="alert">Un repos est déjà enregistré cette semaine pour : {restConflicts.map(employee => employee.name).join(', ')}.</p>}
          {!roster.length && <p className="form-note">Aucune employée approuvée en service à cette date.</p>}
        </section>}
        {rows.map(({ key, takes, pending, value, taken, employee, credit, shortage }) => <section className="panel point-employee" key={key}>
          <div className="form-section-heading"><h3>{employee.name}</h3><span>{pending.length ? `${pending.length} prise(s) à rapprocher` : 'Point déjà enregistré'}</span></div>
          <p className="form-note">Gérant : {profiles.find(p => p.id === value.managerId)?.name || (profile?.id === value.managerId ? profile?.name : 'Compte historique')}</p>
          <div className="detail-callout"><span>Total de marchandise prise · toutes les prises comprises</span><strong>{fcfa(taken)}</strong><p>{takes.length} passage(s) au comptoir additionné(s)</p></div>
          {takes.length > 1 && <details className="secondary-section"><summary>Voir les {takes.length} prises de cette serveuse</summary>{takes.map(take => <div className="detail-line" key={take.id}><span>{dateLabel(take.createdAt, { hour: '2-digit', minute: '2-digit' })}</span><strong>{fcfa(receivedValue(take))}</strong></div>)}</details>}
          {pending.length > 0 ? <>
            <div className="form-grid">
              <Field label={`Cash rapporté par ${employee.name} (FCFA)`}><Input {...amounts} value={value.cash} onChange={e => update(key, { cash: Number(e.target.value) })} required /></Field>
              <Field label={`Mobile Money rapporté par ${employee.name} (FCFA)`}><Input {...amounts} value={value.momo} onChange={e => update(key, { momo: Number(e.target.value) })} required /></Field>
              <Field label={`Dépenses de ${employee.name} (FCFA)`}><Input {...amounts} value={value.expense} onChange={e => update(key, { expense: Number(e.target.value) })} /></Field>
              <Field label={`Justification des dépenses de ${employee.name}`}><Input value={value.expenseNote} minLength={value.expense ? 3 : undefined} onChange={e => update(key, { expenseNote: e.target.value })} required={value.expense > 0} /></Field>
            </div>
            {value.clientCredits.map((client, index) => <div className="form-grid" key={index}>
              <Field label={`Client à crédit ${index + 1} · ${employee.name}`}><Input value={client.client} maxLength={150} onChange={e => update(key, { clientCredits: value.clientCredits.map((c, i) => i === index ? { ...c, client: e.target.value } : c) })} required={client.amount > 0} minLength={2} /></Field>
              <Field label={`Contact du client ${index + 1} · ${employee.name}`}><Input value={client.contact} maxLength={80} onChange={e => update(key, { clientCredits: value.clientCredits.map((c, i) => i === index ? { ...c, contact: e.target.value } : c) })} /></Field>
              <Field label={`Montant dû par le client ${index + 1} · ${employee.name} (FCFA)`}><Input {...amounts} value={client.amount} onChange={e => update(key, { clientCredits: value.clientCredits.map((c, i) => i === index ? { ...c, amount: Number(e.target.value) } : c) })} /></Field>
              <Button type="button" variant="ghost" onClick={() => update(key, { clientCredits: value.clientCredits.filter((_, i) => i !== index) })}>Retirer ce crédit</Button>
            </div>)}
            <Button type="button" variant="secondary" blocked={creditProblems(data.settings.creditAllowed, value.clientCredits.length, profile?.role === 'admin')} onClick={() => update(key, { clientCredits: [...value.clientCredits, { client: '', contact: '', amount: 0 }] })}>Ajouter un crédit client pour {employee.name}</Button>
            <div className={`calculation-result ${shortage < 0 ? 'invalid' : shortage > 0 ? 'has-shortage' : ''}`}><span>{shortage < 0 ? `Excédent à corriger pour ${employee.name}` : `Manquant de ${employee.name}`}<small>Marchandise prise − Cash − Mobile Money − dépenses − crédits clients</small></span><strong>{fcfa(Math.abs(shortage))}</strong></div>
          </> : <div className="mini-totals"><span>Cash<strong>{fcfa(value.cash)}</strong></span><span>Mobile Money<strong>{fcfa(value.momo)}</strong></span><span>Dépenses<strong>{fcfa(value.expense)}</strong></span><span>Crédits<strong>{fcfa(credit)}</strong></span><span>Manquant<strong>{fcfa(takes.reduce((n, s) => n + s.shortage, 0))}</strong></span></div>}
        </section>)}
        {!rows.length && !controlled && <Empty title="Aucune prise enregistrée sur votre compte" text="Enregistrez la serveuse et le montant des produits pris avant de faire le point." />}
        <LossSection date={date} managerId={profile?.role === 'manager' ? profile.id : undefined} notify={notify} readOnly={!!existing} />
        <ConsignmentSection date={date} managerId={profile?.role === 'manager' ? profile.id : undefined} notify={notify} readOnly={!!existing} />
        <div className="mini-totals"><span>Marchandise prise<strong>{fcfa(total.taken)}</strong></span><span>Cash<strong>{fcfa(total.cash)}</strong></span><span>Mobile Money<strong>{fcfa(total.momo)}</strong></span><span>Total rapporté<strong>{fcfa(total.cash + total.momo)}</strong></span><span>Dépenses<strong>{fcfa(total.expense)}</strong></span><span>Crédits clients<strong>{fcfa(total.credit)}</strong></span><span>Manquants<strong>{fcfa(total.shortage)}</strong></span></div>
        {otherPending && <p className="form-note">D’autres gérants ont des prises à pointer. Votre point sera enregistré sur votre compte ; la dernière validation clôturera la journée entière.</p>}
        {!existing?.productTotals?.length && !otherPending && data.dailyProductReportVersion === 1 && <section className="secondary-section">
          <label className="checkbox-label"><input type="checkbox" checked={includeProducts} onChange={e => setIncludeProducts(e.target.checked)} />Compléter le rapport quotidien des produits</label>
          <p className="form-note">Renseignez les quantités vendues de la journée pour obtenir les détails par produit dans les rapports PDF. Vous pouvez enregistrer le point financier puis revenir compléter ces quantités une seule fois.</p>
          {includeProducts && <><div className="table-scroll"><table><thead><tr><th>Produit</th><th>Bouteilles / unités totales vendues</th><th>Dont casiers complets vendus</th></tr></thead><tbody>{counts.map((count, index) => { const product = data.products.find(p => p.id === count.productId)!; return <tr key={count.productId}><td>{product.name}</td><td><Input {...amounts} max={100000} aria-label={`Quantité totale vendue ${product.name}`} value={count.sold} onChange={e => setCounts(old => old.map((row, i) => i === index ? { ...row, sold: Number(e.target.value) } : row))} required /></td><td>{product.family === 'sobebra' ? <Input {...amounts} max={Math.floor(count.sold / product.pack)} aria-label={`Casiers complets vendus ${product.name}`} value={count.casesSold} onChange={e => setCounts(old => old.map((row, i) => i === index ? { ...row, casesSold: Number(e.target.value) } : row))} required /> : '—'}</td></tr>; })}</tbody></table></div><div className="mini-totals"><span>Total des produits<strong>{fcfa(productReport!.actual)}</strong></span><span>Total des fiches<strong>{fcfa(productReport!.expected)}</strong></span></div><ErrorMessage error={productReport?.error || ''} /></>}
        </section>}
        {existing ? <div className="success-box"><ShieldCheck size={18} />Point de la journée enregistré et journée clôturée. {existing.note}</div> : <Field label="Rappels et justification des absences"><textarea className="input" rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="Indiquez les absences et les informations utiles au promoteur…" /></Field>}
        <ErrorMessage error={error} />
      </div>
      <div className="form-footer"><Button type="button" variant="secondary" icon={Send} onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(recap(data, sheets, date))}`, '_blank', 'noopener,noreferrer')}>Partager le récapitulatif</Button>{!existing ? <Button type="submit" blocked={busy || synchronizing ? busyProblem : blockers}>Enregistrer le point de la journée</Button> : includeProducts && !existing.productTotals?.length && <Button type="submit" blocked={busy || synchronizing ? busyProblem : blockers}>Enregistrer le rapport produits</Button>}</div>
    </form>
  </Modal>;
}
