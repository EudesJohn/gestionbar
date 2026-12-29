import { ActionButton } from './Help';
import { useState } from 'react';
import { ArrowUpRight, Banknote, CalendarDays, Check, ClipboardCheck, FileCheck2, History, Package, Plus, ShieldCheck, TrendingUp, Users, Wallet, Wine } from 'lucide-react';
import { useStore } from '../store';
import { activeSheets, debtTotal, payrollPreview, salesValue, summary } from '../lib/domain';
import { dateLabel, fcfa, money, monthLabel, today } from '../lib/format';
import type { Command, Employee, Page, Settings as SettingsType } from '../types';
import { AccountsPanel } from './AccountsPanel';
import { AdminCredentials } from './AdminCredentials';
import { ReportsPage } from './ReportsPage';
import { ManagerAccount } from './ManagerAccount';
import { CataloguePage, CentralStockPage } from './StockPages';
import { BottleCatalogue, BottleStock } from './BottleStockPages';
import { PunishmentsPage } from './PunishmentsPage';
import { PayrollPeriods } from './PayrollPeriods';
import type { ModalState } from './Forms';
import { debtLabels } from './Forms';
import { Avatar, Badge, Button, Empty, ErrorMessage, Field, Input, PageTitle, SearchInput, SectionTitle, Select, Stat } from './ui';
import { attendanceLabels } from '../lib/attendance';
import { dailyReceiptProgress, receiptDay } from '../lib/daily-receipts';
import type { ManagerSelection } from './ManagerStockSummary';
import { busyProblem, closedDayProblem } from '../lib/action-feedback';
import { CorrectionsPage } from './CorrectionsPage';
import { AdminReset } from './AdminReset';

interface Props extends ManagerSelection { page: Page; date: string; setDate: (value: string) => void; open: (modal: ModalState) => void; notify: (text: string) => void; initialManagerOperation?: 'entrust' | 'allocate'; initialSettingsTab?: 'general' | 'accounts' | 'credentials' }
export function Pages(props: Props) {
  switch (props.page) {
    case 'corrections': return <CorrectionsPage notify={props.notify} />;
    case 'daily': return <Daily {...props} />;
    case 'team': return <Team {...props} />;
    case 'products': return <ProductsPage {...props} />;
    case 'stock': return <StockPage {...props} />;
    case 'manager': return <ManagerPage {...props} />;
    case 'debts': return <Debts {...props} />;
    case 'punishments': return <PunishmentsPage notify={props.notify}/>;
    case 'payroll': return <PayrollPage {...props} />;
    case 'reports': return <ReportsPage {...props} />;
    case 'settings': return <SettingsPage {...props} />;
    default: return null;
  }
}
function ProductsPage(props: Props) { const { data } = useStore(); return data.featureVersion===4?<BottleCatalogue {...props}/>:data.calculationVersion === 3 ? <CataloguePage {...props} /> : <LegacyProducts {...props} />; }
function StockPage(props: Props) { const { data } = useStore(); return data.featureVersion===4?<BottleStock {...props}/>:data.calculationVersion === 3 ? <CentralStockPage {...props} /> : <LegacyStock {...props} />; }
function ManagerPage(props: Props) { const { data } = useStore(); return data.calculationVersion === 3 ? <ManagerAccount {...props} initialOperation={props.initialManagerOperation} /> : <Empty title="Mise à jour du compte gérant attendue" text="Installez la migration « saisie en montants » dans Supabase pour activer les casiers, le compte du gérant et les dépôts séparés." />; }
function DateInput({ date, setDate }: Pick<Props, 'date' | 'setDate'>) { return <div className="date-input"><CalendarDays size={16} /><Input type="date" aria-label="Choisir la date" max={today()} value={date} onChange={e => e.target.value && setDate(e.target.value)} /></div>; }
function Daily({ date, setDate, open }: Props) {
  const { data, profile } = useStore(); const [search, setSearch] = useState(''); const [tab, setTab] = useState('active');
  const all = data.sheets.filter(s => s.date === date && (profile?.role === 'admin' || s.managerId === profile?.id));
  const visible = all.filter(s => (tab === 'all' || s.status === 'validated') && data.employees.find(e => e.id === s.employeeId)?.name.toLowerCase().includes(search.toLowerCase()));
  const grouped = new Map<string, typeof visible>(); for (const sheet of visible) grouped.set(sheet.employeeId, [...(grouped.get(sheet.employeeId) || []), sheet]);
  const totals = summary(all.filter(s => s.status === 'validated')), closed = data.closures.some(c => c.date === date), pending = all.filter(s => s.status === 'validated' && s.collectionStatus === 'pending').length;
  if (receiptDay(data, date)) {
    const roster = dailyReceiptProgress(data, date).filter(row => row.employee.name.toLowerCase().includes(search.toLowerCase()));
    return <>
      <PageTitle eyebrow="LE POINT DE CHAQUE SERVEUSE" title="Fiche du jour" description="Renseignez chacune, puis validez la valeur des autres produits pour terminer la journée." actions={<><DateInput date={date} setDate={setDate} /><Button variant="secondary" icon={FileCheck2} onClick={() => open({ type: 'closure' })}>Point de la journée</Button><Button icon={Plus} blocked={closed && closedDayProblem(date)} onClick={() => open({ type: 'sheet' })}>Enregistrer le point d’une serveuse</Button></>} />
      <div className="stats-grid"><Stat label="Total déclaré" value={money(totals.sales)} icon={TrendingUp} /><Stat label="Cash remis" value={money(totals.cash)} icon={Banknote} color="blue" /><Stat label="Momo remis" value={money(totals.momo)} icon={Wallet} color="purple" /><Stat label="Manquants" value={money(totals.shortage)} icon={Wallet} color="orange" /></div>
      <section className="panel"><div className="list-toolbar"><SearchInput value={search} onChange={setSearch} placeholder="Rechercher une serveuse…" /></div><div className="table-scroll"><table><thead><tr><th>Serveuse</th><th>Situation</th><th>Cash</th><th>Momo</th><th>Manquant</th><th>Dettes clients</th><th>Total</th><th /></tr></thead><tbody>{roster.map(row => {
        const entries = row.sheets.filter(s => profile?.role === 'admin' || s.managerId === profile?.id), t = summary(entries);
        return <tr key={row.employee.id}><td>{row.employee.name}</td><td>{row.attendance ? attendanceLabels[row.attendance.status] : <Badge tone="orange">À renseigner</Badge>}</td><td>{fcfa(t.cash)}</td><td>{fcfa(t.momo)}</td><td>{fcfa(t.shortage)}</td><td>{fcfa(t.credit)}</td><td>{fcfa(t.sales)}</td><td>{entries[0] && <Button variant="ghost" onClick={() => open({ type: 'sheet-detail', id: entries[0].id })}>Détail</Button>}</td></tr>;
      })}</tbody><tfoot><tr><td>TOTAL</td><td /><td>{fcfa(totals.cash)}</td><td>{fcfa(totals.momo)}</td><td>{fcfa(totals.shortage)}</td><td>{fcfa(totals.credit)}</td><td>{fcfa(totals.sales)}</td><td /></tr></tfoot></table></div></section>
    </>;
  }
  return <>
    <PageTitle eyebrow="AU FIL DE LA JOURNÉE" title="Fiche du jour" description="Ajoutez chaque prise. Le point de fin de journée regroupe les montants par serveuse." actions={<><DateInput date={date} setDate={setDate} /><Button icon={FileCheck2} onClick={() => open({ type: 'closure' })}>Point de la journée</Button><Button variant="secondary" icon={Plus} onClick={() => open({ type: 'sheet' })} blocked={closed && closedDayProblem(date)}>Enregistrer une prise</Button></>} />
    <div className="stats-grid"><Stat label="Marchandise prise" value={money(totals.sales)} icon={TrendingUp} note={`${pending} prise(s) à pointer`} /><Stat label="Total remis" value={money(totals.cash + totals.momo)} icon={Banknote} color="blue" /><Stat label="Dépenses justifiées" value={money(totals.expense)} icon={Wallet} color="purple" /><Stat label="Manquants imputés" value={money(totals.shortage)} icon={Wallet} color="orange" /></div>
    <section className="panel"><div className="list-toolbar"><div className="segmented"><ActionButton className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>Fiches validées</ActionButton><ActionButton className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>Tout l’historique</ActionButton></div><SearchInput value={search} onChange={setSearch} placeholder="Rechercher une serveuse…" /></div>
      <div className="table-scroll"><table><thead><tr><th>Serveuse · passages</th><th>Produits pris</th><th>Cash</th><th>Momo</th><th>Dépenses</th><th>Crédits</th><th>Manquant</th><th>Point</th></tr></thead><tbody>{[...grouped].map(([id, rows]) => {
        const employee = data.employees.find(e => e.id === id)!, total = summary(rows), pending = rows.some(s => s.collectionStatus === 'pending');
        return <tr key={id}><td><div className="person-cell"><Avatar name={employee.name} color={employee.color} size="sm" /><strong>{employee.name}</strong></div><details><summary>{rows.length} prise(s) · consulter</summary>{rows.map((s, i) => <div key={s.id} className="detail-line"><span>{i + 1}. {fcfa(salesValue(s))} {s.status === 'reversed' ? '· annulée' : ''}</span><Button variant="ghost" aria-label={`Voir la prise ${i + 1} de ${employee.name}`} onClick={() => open({ type: 'sheet-detail', id: s.id })}>Détail</Button></div>)}</details></td><td className="numeric strong">{fcfa(total.sales)}</td><td className="numeric">{money(total.cash)}</td><td className="numeric">{money(total.momo)}</td><td className="numeric">{money(total.expense)}</td><td className="numeric">{money(total.credit)}</td><td className={`numeric ${total.shortage ? 'orange-text' : ''}`}>{money(total.shortage)}</td><td><Badge tone={pending ? 'orange' : 'green'}>{pending ? 'À faire' : 'Enregistré'}</Badge></td></tr>;
      })}</tbody><tfoot><tr><td>TOTAL VALIDÉ</td><td>{fcfa(totals.sales)}</td><td>{money(totals.cash)}</td><td>{money(totals.momo)}</td><td>{money(totals.expense)}</td><td>{money(totals.credit)}</td><td>{money(totals.shortage)}</td><td>{pending} à pointer</td></tr></tfoot></table></div>
      {!grouped.size && <Empty title="Aucune prise de produits pour cette date" text="Enregistrez la serveuse et le montant des produits pris." />}
      <div className="table-footer"><span>{grouped.size} serveuse(s) · chaque prise reste consultable</span><Button variant="secondary" icon={FileCheck2} onClick={() => open({ type: 'closure' })}>{closed ? 'Consulter le point' : 'Faire le point de la journée'}</Button></div>
    </section>
  </>;
}
export function LegacyDaily({ date, setDate, open }: Props) {
  const { data, profile } = useStore(); const [search, setSearch] = useState(''); const [tab, setTab] = useState('active');
  const all = data.sheets.filter(s => s.date === date); const sheets = all.filter(s => (tab === 'all' || s.status === 'validated') && data.employees.find(e => e.id === s.employeeId)?.name.toLowerCase().includes(search.toLowerCase()));
  const totals = summary(activeSheets(data, date)); const closed = data.closures.some(c => c.date === date);
  return <><PageTitle eyebrow="AU FIL DE LA JOURNÉE" title="Fiche du jour" description="Une fiche par serveuse. Une journée sous contrôle." actions={<><DateInput date={date} setDate={setDate} /><Button icon={Plus} onClick={() => open({ type: 'sheet' })} disabled={closed}>Nouvelle fiche</Button></>} /><div className="stats-grid"><Stat label="Ventes enregistrées" value={money(totals.sales)} icon={TrendingUp} /><Stat label="Total remis" value={money(totals.cash + totals.momo)} icon={Banknote} color="blue" /><Stat label="Dépenses justifiées" value={money(totals.expense)} icon={Wallet} color="purple" /><Stat label="Manquants imputés" value={money(totals.shortage)} icon={Wallet} color="orange" /></div><section className="panel"><div className="list-toolbar"><div className="segmented"><ActionButton className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>Fiches validées</ActionButton><ActionButton className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>Tout l’historique</ActionButton></div><SearchInput value={search} onChange={setSearch} placeholder="Rechercher une serveuse…" /></div><div className="table-scroll"><table><thead><tr><th>Serveuse</th><th className="numeric">Ventes</th><th className="numeric">Cash</th><th className="numeric">Momo</th><th className="numeric">Manquant</th><th>Statut</th><th /></tr></thead><tbody>{sheets.map(s => { const e = data.employees.find(e => e.id === s.employeeId)!; return <tr key={s.id}><td><div className="person-cell"><Avatar name={e.name} color={e.color} size="sm" /><strong>{e.name}</strong></div></td><td className="numeric strong">{fcfa(salesValue(s))}</td><td className="numeric">{money(s.cash)}</td><td className="numeric">{money(s.momo)}</td><td className={`numeric ${s.shortage ? 'orange-text' : 'muted'}`}>{money(s.shortage)}</td><td><Badge tone={s.status === 'validated' ? 'green' : 'gray'}>{s.status === 'validated' ? 'Validée' : 'Annulée'}</Badge></td><td><ActionButton className="icon-button" aria-label={`Consulter la fiche de ${e.name}`} onClick={() => open({ type: 'sheet-detail', id: s.id })}><ArrowUpRight size={17} /></ActionButton></td></tr>; })}</tbody></table></div>{!sheets.length && <Empty title="La journée commence ici" text="Ajoutez une fiche pour enregistrer les ventes et les remises de marchandise." />}<div className="table-footer"><span><ShieldCheck size={15} />{closed ? 'Journée clôturée et verrouillée' : `${sheets.length} fiche(s) · montants en FCFA`}</span>{profile && ['admin', 'manager'].includes(profile.role) && <Button variant="secondary" icon={FileCheck2} onClick={() => open({ type: 'closure' })}>{closed ? 'Voir la clôture' : 'Clôturer la journée'}</Button>}</div></section><section className="panel secondary-section"><SectionTitle title="Dettes soldées aujourd’hui" description="Ces remboursements réduisent les retenues, sans augmenter les ventes du jour." />{data.settlements.filter(s => s.date === date && ['cash', 'momo'].includes(s.method)).length ? data.settlements.filter(s => s.date === date && ['cash', 'momo'].includes(s.method)).map(s => { const debt = data.debts.find(d => d.id === s.debtId); return <div className="detail-line padded-line" key={s.id}><span>{data.employees.find(e => e.id === debt?.employeeId)?.name}<small>{s.note || debt?.note}</small></span><Badge>{fcfa(s.amount)} · {s.method === 'momo' ? 'Momo' : 'Cash'}</Badge></div>; }) : <p className="panel-note">Aucun remboursement enregistré pour cette date.</p>}</section></>;
}
function Team({ open, notify }: Props) {
  const { data, profile } = useStore(); const [search, setSearch] = useState(''); const [tab, setTab] = useState('active');
  const employees = data.employees.filter(e => e.approvalStatus !== 'pending' && e.approvalStatus !== 'rejected' && (tab === 'all' || e.status === tab) && e.name.toLowerCase().includes(search.toLowerCase()));
  const pendingHires = profile?.role === 'admin' ? data.employees.filter(e => e.approvalStatus === 'pending') : [];
  const pendingReleases = profile?.role === 'admin' ? data.employees.filter(e => e.approvalStatus !== 'pending' && e.approvalStatus !== 'rejected' && e.status === 'active' && e.releaseStatus === 'pending') : [];
  return <><PageTitle eyebrow="LES VISAGES DE VOTRE BAR" title="Votre équipe" description="Un suivi clair, de la prise de service au dernier salaire." actions={<Button icon={Plus} onClick={() => open({ type: 'employee' })}>Ajouter une serveuse</Button>} />{profile?.role === 'admin' && <PendingHiringRequests employees={pendingHires} notify={notify} />}{profile?.role === 'admin' && <PendingReleaseRequests employees={pendingReleases} notify={notify} />}<div className="team-summary"><span className="summary-icon"><Users size={24} /></span><div><strong>{data.employees.filter(e => e.approvalStatus !== 'pending' && e.approvalStatus !== 'rejected' && e.status === 'active').length} serveuses actives</strong><span>Une équipe, des responsabilités bien définies.</span></div><Badge tone="green" dot>Équipe de {data.settings.location.split(',')[0]}</Badge></div><div className="list-toolbar standalone"><div className="segmented"><ActionButton className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>En service</ActionButton><ActionButton className={tab === 'departed' ? 'active' : ''} onClick={() => setTab('departed')}>Anciens contrats</ActionButton><ActionButton className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>Tout le personnel</ActionButton></div><SearchInput value={search} onChange={setSearch} placeholder="Rechercher un nom…" /></div><div className="employee-grid">{employees.map(e => { const sales = summary(activeSheets(data).filter(s => s.employeeId === e.id && s.date.slice(0, 7) === today().slice(0, 7))); const pendingRelease = e.status === 'active' && e.releaseStatus === 'pending'; return <ActionButton className="employee-card" key={e.id} onClick={() => open({ type: 'employee-detail', id: e.id })}><div className="employee-card-top"><Avatar name={e.name} color={e.color} size="lg" /><Badge tone={e.status === 'active' ? pendingRelease ? 'orange' : 'green' : 'gray'} dot>{e.status === 'active' ? pendingRelease ? 'Libération en attente' : 'En service' : 'Libérée'}</Badge></div><h3>{e.name}</h3><p>Depuis le {dateLabel(e.hiredOn, { day: 'numeric', month: 'short', year: 'numeric' })}</p><div className="employee-card-numbers"><span>Ventes ce mois<strong>{fcfa(sales.sales)}</strong></span><span>Dettes restantes<strong className={debtTotal(data, e.id) ? 'orange-text' : ''}>{fcfa(debtTotal(data, e.id))}</strong></span></div><div className="employee-card-footer"><span><CalendarDays size={14} />Repos le {['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][e.restDay]}</span><ArrowUpRight size={16} /></div></ActionButton>; })}</div>{!employees.length && <Empty title="Aucune serveuse dans cette liste" text="Modifiez votre recherche ou ajoutez un nouveau membre à l’équipe." />}</>;
}

function PendingHiringRequests({ employees, notify }: { employees: Employee[]; notify: (text: string) => void }) {
  if (!employees.length) return null;
  return <section className="panel secondary-section"><SectionTitle title="Demandes d’embauche en attente" description="Une demande ne rejoint pas l’effectif avant votre approbation du salaire et de la date de prise de service." action={<Badge tone="orange">{employees.length} à traiter</Badge>} />
    <div className="employee-grid">{employees.map(employee => <PendingHiringCard employee={employee} key={employee.id} notify={notify} />)}</div>
  </section>;
}

function PendingReleaseRequests({ employees, notify }: { employees: Employee[]; notify: (text: string) => void }) {
  if (!employees.length) return null;
  return <section className="panel secondary-section"><SectionTitle title="Demandes de libération en attente" description="Une libération demandée par un gérant reste en attente : la serveuse n’est retirée de l’effectif qu’après votre approbation." action={<Badge tone="orange">{employees.length} à traiter</Badge>} />
    <div className="employee-grid">{employees.map(employee => <PendingReleaseCard employee={employee} key={employee.id} notify={notify} />)}</div>
  </section>;
}

function PendingReleaseCard({ employee, notify }: { employee: Employee; notify: (text: string) => void }) {
  const { execute, busy: synchronizing } = useStore();
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (command: Command, success: string) => {
    setBusy(true); setError('');
    try { const result = await execute(command); notify(result === 'queued' ? 'Décision conservée en attente de synchronisation.' : success); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  return <article className="employee-card">
    <div className="employee-card-top"><div><h3>{employee.name}</h3><p>Libération demandée le {dateLabel(employee.releaseRequestedOn || today())}</p></div><Badge tone="orange">En attente</Badge></div>
    <p className="form-note">Motif : {employee.releaseReason || 'non renseigné'}</p>
    <div className="page-actions"><Button type="button" disabled={busy || synchronizing} onClick={() => void run({ type: 'employee.depart.approve', payload: { id: employee.id } }, `${employee.name} est libérée et retirée de l’effectif.`)}>Approuver la libération</Button><Button type="button" variant="ghost" disabled={busy || synchronizing} onClick={() => setRejecting(value => !value)}>{rejecting ? 'Masquer le refus' : 'Refuser la demande'}</Button></div>
    {rejecting && <form className="secondary-section" onSubmit={event => { event.preventDefault(); void run({ type: 'employee.depart.reject', payload: { id: employee.id, reason: rejectReason } }, `La libération de ${employee.name} a été refusée.`); }}><Field label={`Motif du refus de ${employee.name}`}><Input value={rejectReason} onChange={event => setRejectReason(event.target.value)} minLength={3} maxLength={500} required /></Field><Button type="submit" variant="danger" disabled={busy || synchronizing}>Confirmer le refus</Button></form>}
    <ErrorMessage error={error} />
  </article>;
}

function PendingHiringCard({ employee, notify }: { employee: Employee; notify: (text: string) => void }) {
  const { execute, busy: synchronizing } = useStore();
  const [salary, setSalary] = useState(employee.salary || 30000);
  const [hiredOn, setHiredOn] = useState(employee.hiredOn || today());
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (command: Command, success: string) => {
    setBusy(true); setError('');
    try { const result = await execute(command); notify(result === 'queued' ? 'Demande conservée en attente de synchronisation.' : success); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  return <article className="employee-card">
    <div className="employee-card-top"><div><h3>{employee.name}</h3><p>Prise de service proposée : {dateLabel(employee.hiredOn)}</p></div><Badge tone="orange">En attente</Badge></div>
    <p className="form-note">Téléphone : {employee.phone || 'non renseigné'} · Référence : {employee.sponsor || 'non renseignée'}</p>
    <form onSubmit={event => { event.preventDefault(); void run({ type: 'employee.approve', payload: { id: employee.id, salary, hiredOn } }, `${employee.name} est approuvée et ajoutée à l’équipe.`); }}>
      <div className="form-grid"><Field label={`Salaire mensuel de ${employee.name} (FCFA)`}><Input type="number" min={1} max={1_000_000_000} step={1} inputMode="numeric" value={salary} onChange={event => setSalary(Number(event.target.value))} required /></Field><Field label={`Date de prise de service de ${employee.name}`}><Input type="date" max={today()} value={hiredOn} onChange={event => setHiredOn(event.target.value)} required /></Field></div>
      <div className="page-actions"><Button type="submit" blocked={busy || synchronizing ? busyProblem : salary <= 0 && { title: 'Salaire à définir', reason: 'Le salaire mensuel doit être supérieur à zéro pour approuver l’embauche.', steps: [`Renseignez le salaire mensuel de ${employee.name} et vérifiez sa date de prise de service.`] }}>Approuver l’embauche</Button><Button type="button" variant="ghost" disabled={busy || synchronizing} onClick={() => setRejecting(value => !value)}>{rejecting ? 'Masquer le refus' : 'Refuser la demande'}</Button></div>
    </form>
    {rejecting && <form className="secondary-section" onSubmit={event => { event.preventDefault(); void run({ type: 'employee.reject', payload: { id: employee.id, reason: rejectReason } }, `La demande de ${employee.name} a été refusée.`); }}><Field label={`Motif du refus de ${employee.name}`}><Input value={rejectReason} onChange={event => setRejectReason(event.target.value)} minLength={3} maxLength={500} required /></Field><Button type="submit" variant="danger" disabled={busy || synchronizing}>Confirmer le refus</Button></form>}
    <ErrorMessage error={error} />
  </article>;
}

export function LegacyProducts({ open }: Props) {
  const { data, profile } = useStore(); const [search, setSearch] = useState(''); const [category, setCategory] = useState('Tous'); const products = data.products.filter(p => (category === 'Tous' || p.category === category) && p.name.toLowerCase().includes(search.toLowerCase()));
  const canManage = profile?.role === 'admin';
  return <><PageTitle eyebrow="LA CARTE, BIEN ORGANISÉE" title="Catalogue produits" description="Vos références, leurs prix et leurs conditionnements." actions={canManage && <Button icon={Plus} onClick={() => open({ type: 'product' })}>Ajouter un produit</Button>} /><section className="panel"><div className="list-toolbar"><div className="category-tabs">{['Tous', 'Locale', 'Importée', 'Sans alcool', 'Autre'].map(c => <ActionButton key={c} className={category === c ? 'active' : ''} onClick={() => setCategory(c)}>{c}{c === 'Tous' && <span>{data.products.length}</span>}</ActionButton>)}</div><SearchInput value={search} onChange={setSearch} placeholder="Chercher un produit…" /></div><div className="table-scroll"><table><thead><tr><th>Produit</th><th>Catégorie</th><th>Conditionnement</th>{canManage && <th className="numeric">Achat / unité</th>}<th className="numeric">Vente / unité</th>{canManage && <th className="numeric">Marge / unité</th>}<th className="numeric">En réserve</th></tr></thead><tbody>{products.map(p => <tr key={p.id}><td><div className="product-cell"><span className={`product-icon category-${p.category === 'Locale' ? 'local' : p.category === 'Importée' ? 'import' : 'soft'}`}><Wine size={20} /></span><strong>{p.name}</strong></div></td><td><Badge tone="gray">{p.category}</Badge></td><td>{p.pack} bouteilles / casier</td>{canManage && <td className="numeric">{fcfa(p.cost)}</td>}<td className="numeric strong">{fcfa(p.price)}</td>{canManage && <td className="numeric green-text">{fcfa(p.price - p.cost)}</td>}<td className="numeric"><Badge tone={p.stock <= p.threshold ? 'orange' : 'green'}>{p.stock} bt.</Badge></td></tr>)}</tbody></table></div>{!products.length && <Empty title="Aucun produit trouvé" text="Essayez un autre nom ou une autre catégorie." />}<div className="table-footer"><span>{products.length} produit(s) · prix en FCFA</span><span>Les prix validés restent conservés sur les anciennes fiches.</span></div></section></>;
}
export function LegacyStock({ open }: Props) {
  const { data, profile } = useStore(); const admin = profile?.role === 'admin'; const [tab, setTab] = useState('stock'); const [search, setSearch] = useState(''); const [low, setLow] = useState(false);
  const products = data.products.filter(p => (!low || p.stock <= p.threshold) && p.name.toLowerCase().includes(search.toLowerCase()));
  return <><PageTitle eyebrow="CHAQUE BOUTEILLE COMPTE" title="Stock & inventaire" description="De l’arrivée en réserve à la remise à votre équipe." actions={admin && <><Button variant="secondary" icon={ClipboardCheck} onClick={() => open({ type: 'inventory' })}>Faire un inventaire</Button><Button icon={Plus} onClick={() => open({ type: 'supply' })}>Approvisionner</Button></>} /><div className="stats-grid three"><Stat label="Total physique (bouteilles)" value={money(data.products.reduce((s, p) => s + p.stock, 0))} unit="bouteilles" icon={Package} />{admin && <Stat label="Valeur du stock à l’achat" value={money(data.products.reduce((s, p) => s + p.stock * p.cost, 0))} icon={Banknote} color="blue" />}<Stat label="Produits sous le seuil" value={String(data.products.filter(p => p.stock <= p.threshold).length)} unit="références" icon={Wine} color="orange" /></div><section className="panel"><div className="list-toolbar"><div className="segmented"><ActionButton className={tab === 'stock' ? 'active' : ''} onClick={() => setTab('stock')}>État du stock</ActionButton><ActionButton className={tab === 'movements' ? 'active' : ''} onClick={() => setTab('movements')}>Mouvements</ActionButton></div><div className="toolbar-right">{tab === 'stock' && <label className="checkbox-label"><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)} />Stock bas</label>}<SearchInput value={search} onChange={setSearch} placeholder="Rechercher un produit…" /></div></div><div className="table-scroll">{tab === 'stock' ? <table><thead><tr><th>Produit</th><th className="numeric">Stock théorique</th><th className="numeric">Équivalent casiers</th><th className="numeric">Seuil d’alerte</th><th>Disponibilité</th></tr></thead><tbody>{products.map(p => <tr key={p.id}><td><div className="product-cell"><span className="product-icon"><Wine size={19} /></span><strong>{p.name}</strong></div></td><td className="numeric strong">{p.stock} bouteilles</td><td className="numeric">{Math.floor(p.stock / p.pack)} + {p.stock % p.pack} bt.</td><td className="numeric">{p.threshold} bouteilles</td><td><Badge tone={p.stock <= p.threshold ? 'orange' : 'green'} dot>{p.stock <= p.threshold ? 'À réapprovisionner' : 'Stock disponible'}</Badge></td></tr>)}</tbody></table> : <table><thead><tr><th>Date</th><th>Produit</th><th>Type</th><th className="numeric">Quantité</th><th>Motif / référence</th></tr></thead><tbody>{[...data.movements].reverse().filter(m => data.products.find(p => p.id === m.productId)?.name.toLowerCase().includes(search.toLowerCase())).slice(0, 150).map(m => <tr key={m.id}><td>{dateLabel(m.date, { day: 'numeric', month: 'short' })}</td><td className="strong">{data.products.find(p => p.id === m.productId)?.name}</td><td><Badge tone={m.quantity >= 0 ? 'green' : 'orange'}>{{ supply: 'Entrée', issue: 'Remise serveuse', inventory: 'Inventaire', reversal: 'Écriture inverse', loss: 'Casse / fuite' }[m.type]}</Badge></td><td className={`numeric ${m.quantity > 0 ? 'green-text' : 'orange-text'}`}>{m.quantity > 0 ? '+' : ''}{m.quantity}</td><td>{m.note}</td></tr>)}</tbody></table>}</div><div className="table-footer"><span><ShieldCheck size={15} />Les remises sont sorties du stock une seule fois.</span><span>Stock exprimé en bouteilles</span></div></section><div className="info-box page-info"><Package size={20} /><p>La réserve et les marchandises confiées aux serveuses sont suivies séparément. Un manquant financier est porté sur la dette de la serveuse ; il ne diminue pas à nouveau la réserve.</p></div></>;
}
function Debts({ open }: Props) {
  const { data } = useStore(); const [search, setSearch] = useState(''); const [tab, setTab] = useState('open'); const [kind, setKind] = useState('all');
  const debts = [...data.debts].reverse().filter(d => (tab === 'all' || (tab === 'open' ? d.balance > 0 : d.balance === 0)) && (kind === 'all' || d.kind === kind) && `${data.employees.find(e => e.id === d.employeeId)?.name} ${d.note}`.toLowerCase().includes(search.toLowerCase()));
  return <><PageTitle eyebrow="DES COMPTES TRANSPARENTS" title="Dettes & manquants" description="Chaque dette a un nom. Chaque remboursement laisse une trace." actions={<Button icon={Plus} onClick={() => open({ type: 'debt' })}>Enregistrer une dette</Button>} /><div className="stats-grid three"><Stat label="Solde total à régulariser" value={money(debtTotal(data))} icon={Wallet} color="orange" /><Stat label="Avances en cours" value={money(data.debts.filter(d => d.kind === 'advance').reduce((s, d) => s + d.balance, 0))} icon={Banknote} color="blue" /><Stat label="Remboursements enregistrés" value={money(data.settlements.filter(s => s.method !== 'reversal').reduce((s, x) => s + x.amount, 0))} icon={Check} /></div><section className="panel"><div className="list-toolbar"><div className="segmented"><ActionButton className={tab === 'open' ? 'active' : ''} onClick={() => setTab('open')}>En cours</ActionButton><ActionButton className={tab === 'paid' ? 'active' : ''} onClick={() => setTab('paid')}>Soldées</ActionButton><ActionButton className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>Toutes</ActionButton></div><div className="toolbar-right"><Select aria-label="Filtrer par type de dette" value={kind} onChange={e => setKind(e.target.value)}><option value="all">Tous les types</option>{Object.entries(debtLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select><SearchInput value={search} onChange={setSearch} placeholder="Nom ou motif…" /></div></div><div className="table-scroll"><table><thead><tr><th>Serveuse / motif</th><th>Nature</th><th>Date</th><th className="numeric">Montant initial</th><th className="numeric">Solde restant</th><th>Action</th></tr></thead><tbody>{debts.map(d => { const e = data.employees.find(e => e.id === d.employeeId)!; return <tr key={d.id}><td><div className="person-cell"><Avatar name={e.name} color={e.color} size="sm" /><div><strong>{e.name}{e.status === 'departed' ? ' · sortie' : ''}</strong><small>{d.note}</small></div></div></td><td><Badge tone={d.kind === 'shortage' ? 'orange' : 'gray'}>{debtLabels[d.kind]}</Badge></td><td>{dateLabel(d.date, { day: 'numeric', month: 'short' })}</td><td className="numeric">{fcfa(d.amount)}</td><td className={`numeric strong ${d.balance ? 'orange-text' : 'green-text'}`}>{fcfa(d.balance)}</td><td>{d.balance > 0 ? <Button variant="secondary" onClick={() => open({ type: 'settle', id: d.id })}>Régulariser</Button> : <Badge><Check size={12} />Soldée</Badge>}</td></tr>; })}</tbody></table></div>{!debts.length && <Empty title="Les comptes sont clairs" text="Aucune dette ne correspond à ce filtre." />}<div className="table-footer"><span>{debts.length} écriture(s)</span><span>Solde de la sélection : <strong>{fcfa(debts.reduce((s, d) => s + d.balance, 0))}</strong></span></div></section><div className="info-box page-info"><ShieldCheck size={20} /><p>Une dette soldée n’est plus déduite du salaire. Les règlements partiels et les retenues salariales réduisent le même solde, pour éviter toute double déduction.</p></div></>;
}
function PayrollPage({ open,notify }: Props) {
  const { data, profile } = useStore(); const [month, setMonth] = useState(today().slice(0, 7)); const employees = data.employees.filter(e => e.approvalStatus !== 'pending' && e.approvalStatus !== 'rejected' && e.hiredOn.slice(0, 7) <= month && (!e.departedOn || e.departedOn.slice(0, 7) >= month));
  if(data.featureVersion===4)return <PayrollPeriods notify={notify}/>;
  const rows = employees.map(e => { const paid = data.payrolls.find(p => p.employeeId === e.id && p.month === month); return { employee: e, paid, preview: paid || payrollPreview(data, e, month) }; });
  return <><PageTitle eyebrow="LE TRAVAIL, JUSTEMENT COMPTÉ" title="Salaires" description="Des retenues expliquées et un historique de chaque paiement." actions={<label className="date-input"><CalendarDays size={17} /><input type="month" aria-label="Mois des salaires" max={today().slice(0, 7)} value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label>} /><div className="stats-grid three"><Stat label="Salaires de base" value={money(rows.reduce((s, r) => s + r.preview.base, 0))} icon={Users} color="blue" /><Stat label="Retenues du mois" value={money(rows.reduce((s, r) => s + r.preview.deductions, 0))} icon={Wallet} color="orange" /><Stat label="Net total du mois" value={money(rows.reduce((s, r) => s + r.preview.net, 0))} icon={Banknote} /></div><section className="panel"><SectionTitle title={`Relevés de ${monthLabel(month)}`} description={`Retenue maximale : ${data.settings.deductionCap} % du salaire de base. Le solde restant est reporté.`} action={<Badge tone="gray">{rows.filter(r => r.paid).length} / {rows.length} payés</Badge>} /><div className="table-scroll"><table><thead><tr><th>Serveuse</th><th className="numeric">Base</th><th className="numeric">Retenues</th><th className="numeric">Prime</th><th className="numeric">Net</th><th>Statut</th><th /></tr></thead><tbody>{rows.map(({ employee: e, preview: p, paid }) => <tr key={e.id}><td><div className="person-cell"><Avatar name={e.name} color={e.color} size="sm" /><strong>{e.name}</strong></div></td><td className="numeric">{money(p.base)}</td><td className="numeric orange-text">− {money(p.deductions)}</td><td className="numeric">{money(p.bonus)}</td><td className="numeric strong">{fcfa(p.net)}</td><td><Badge tone={paid ? 'green' : 'orange'} dot>{paid ? 'Payé' : 'À payer'}</Badge></td><td><Button variant="secondary" onClick={() => open({ type: 'payroll', id: e.id, month })}>{paid ? 'Voir le relevé' : profile?.role === 'admin' ? 'Préparer le paiement' : 'Consulter'}</Button></td></tr>)}</tbody></table></div>{!rows.length && <Empty title="Aucun salaire pour ce mois" text="Le personnel actif sur la période apparaîtra ici." />}</section><div className="info-box page-info"><ShieldCheck size={20} /><p>La confirmation du paiement solde les dettes à hauteur des retenues. Les mois déjà payés sont figés. Le salaire de base est mensuel ; un éventuel prorata d’entrée ou de sortie reste à définir.</p></div></>;
}
const actionLabels: Record<string, string> = { 'employee.create': 'Création de serveuse', 'employee.approve': 'Approbation d’embauche', 'employee.reject': 'Refus d’embauche', 'employee.depart': 'Libération en cours de journée', 'employee.depart.approve': 'Approbation de libération', 'employee.depart.reject': 'Refus de libération', 'employee.salary': 'Modification de salaire', 'product.create': 'Ajout de produit', 'stock.supply': 'Approvisionnement', 'stock.inventory': 'Inventaire', 'sheet.create': 'Validation de fiche', 'sheet.reverse': 'Annulation motivée', 'debt.create': 'Création de dette', 'debt.settle': 'Remboursement', 'payroll.pay': 'Paiement de salaire', 'day.close': 'Clôture de journée', 'settings.update': 'Modification des paramètres', 'profile.role': 'Modification des droits', 'profile.name': 'Modification du nom affiché', 'admin.reset_data': 'Suppression des données de la base', UPDATE: 'Mise à jour technique' };
function SettingsPage({ notify, initialSettingsTab }: Props) {
  const { data, profile, execute, demo } = useStore(); const [settings, setSettings] = useState<SettingsType>(data.settings); const [tab, setTab] = useState<string>(initialSettingsTab || 'general'); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const update = <K extends keyof SettingsType>(key: K, value: SettingsType[K]) => setSettings(s => ({ ...s, [key]: value }));
  if (profile?.role !== 'admin') return <Empty title="Accès réservé" text="Les paramètres sont gérés par l’administrateur." />;
  return <>
    <PageTitle eyebrow="UN OUTIL À VOTRE MESURE" title="Paramètres" description="Votre établissement, vos règles de gestion." />
    <div className="list-toolbar standalone"><div className="segmented">
      <ActionButton className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>Établissement</ActionButton>
      <ActionButton className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>Comptes & rôles</ActionButton>
      <ActionButton className={tab === 'credentials' ? 'active' : ''} onClick={() => setTab('credentials')}>Mon compte</ActionButton>
      <ActionButton className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}>Journal d’activité</ActionButton>
      <ActionButton className={tab === 'reset' ? 'active' : ''} onClick={() => setTab('reset')}>Réinitialisation</ActionButton>
    </div></div>
    {tab === 'general' && <div className="settings-grid">
      <form className="panel settings-form" onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError('');
        try { const result = await execute({ type: 'settings.update', payload: settings }); notify(result === 'queued' ? 'Paramètres en attente de confirmation.' : 'Paramètres enregistrés.'); }
        catch (err) { setError((err as Error).message); } finally { setBusy(false); }
      }}>
        <SectionTitle title="Votre établissement" description="Les informations affichées sur vos fiches et vos rapports." />
        <div className="settings-fields"><div className="form-grid">
          <Field label="Nom du bar"><Input value={settings.barName} onChange={e => update('barName', e.target.value)} required /></Field>
          <Field label="Localisation"><Input value={settings.location} onChange={e => update('location', e.target.value)} required /></Field>
        </div><h3 className="subheading">Seuils & retenues</h3><div className="form-grid">
          <Field label="Seuil d’alerte manquant (FCFA)"><Input type="number" min={0} step={1} value={settings.shortageAlert} onChange={e => update('shortageAlert', Number(e.target.value))} required /></Field>
          <Field label="Plafond de dettes par serveuse (FCFA)"><Input type="number" min={0} step={1} value={settings.debtLimit} onChange={e => update('debtLimit', Number(e.target.value))} required /></Field>
          <Field label="Plafond d’avances (FCFA)"><Input type="number" min={0} step={1} value={settings.advanceLimit} onChange={e => update('advanceLimit', Number(e.target.value))} required /></Field>
          <Field label="Retenue maximale du salaire (%)"><Input type="number" min={0} max={100} step={1} value={settings.deductionCap} onChange={e => update('deductionCap', Number(e.target.value))} required /></Field>
          {data.featureVersion===4&&<Field label="Délai de paiement global (jours)"><Input type="number" min={0} max={90} step={1} value={settings.paymentDelayDays??5} onChange={e=>update('paymentDelayDays',Number(e.target.value))} required/></Field>}
          <Field label="Ventes à crédit"><Select value={settings.creditAllowed ? 'yes' : 'no'} onChange={e => update('creditAllowed', e.target.value === 'yes')}><option value="yes">Autorisées dans la limite du plafond</option><option value="no">Désactivées</option></Select></Field>
        </div>{data.featureVersion===4&&<p className="info-box">Le délai de paiement et les retenues doivent être prévus dans le contrat de travail et respecter la loi. Ces paramètres sont modifiables par l’administrateur.</p>}<ErrorMessage error={error} /></div>
        <div className="form-footer"><Button disabled={busy} type="submit">{busy ? 'Enregistrement…' : 'Enregistrer les paramètres'}</Button></div>
      </form>
      <div className="settings-aside"><section className="panel"><SectionTitle title="Règles de cette version" /><ul className="assumption-list">
        <li>Le dépôt est un transfert de fonds déjà encaissés.</li>
        <li>{data.featureVersion===4?'Sur les fiches détaillées, le manquant compare les ventes au cash, au Momo, aux dépenses et aux crédits. Les invendus restent en stock.':'Le manquant se calcule sur la marchandise prise. Le reste déclaré ne diminue pas automatiquement la dette.'}</li>
        <li>{data.featureVersion===4?'Salaire journalier : salaire mensuel ÷ 30. Un mois complet est payé au salaire mensuel entier ; les mois partiels sont plafonnés à ce salaire.':'Le salaire de base est mensuel, sans prorata automatique.'}</li>
        <li>Le jour de repos est bloquant : la serveuse est automatiquement en repos ce jour-là.</li>
        <li>La retenue est plafonnée à la valeur définie ci-contre, par défaut 50 %.</li>
        <li>Les corrections du gérant exigent un motif et une journée encore ouverte.</li>
      </ul></section><div className="info-box"><ShieldCheck size={22} /><p>{demo ? 'Les données de démonstration sont fictives et conservées sur cet appareil.' : 'Les droits et les calculs sont contrôlés par la base de données à chaque validation.'}</p></div></div>
    </div>}
    {tab === 'accounts' && <AccountsPanel notify={notify} />}
    {tab === 'credentials' && <AdminCredentials notify={notify} />}
    {tab === 'reset' && <AdminReset notify={notify} />}
    {tab === 'audit' && <section className="panel">
      <SectionTitle title="Journal d’activité" description={demo ? 'Historique local des actions de démonstration.' : 'Historique écrit par la base, sans modification ni suppression depuis l’application.'} action={<History size={20} />} />
      <div className="table-scroll"><table><thead><tr><th>Date / heure</th><th>Auteur</th><th>Action</th><th>Détail</th></tr></thead><tbody>
        {data.audit.slice(0, 150).map(a => <tr key={a.id}><td>{new Date(a.date).toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td className="strong">{a.actor}</td><td><Badge tone="gray">{actionLabels[a.action] || a.action}</Badge></td><td>{a.detail}</td></tr>)}
      </tbody></table></div>
      {!data.audit.length && <Empty title="L’historique commence ici" text="Chaque nouvelle action sera affichée dans ce journal." />}
    </section>}
  </>;
}
