import { useEffect, useRef, useState } from 'react';
import { Bell, BookOpen, ChartNoAxesCombined, Check, ChevronDown, ChevronRight, CircleHelp, ClipboardList, CloudCheck, LayoutDashboard, Menu, Package, Search, Settings, ShieldCheck, Store, Users, Wallet, Wine, X, WifiOff, RefreshCw } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useStore } from './store';
import { Dashboard } from './components/Dashboard';
import { Forms } from './components/Forms';
import type { ModalState } from './components/Forms';
import { Pages } from './components/Pages';
import { Avatar, Badge, Button, ErrorMessage, Field, Input, Modal, SearchInput } from './components/ui';
import { today, fcfa,shiftDate,dateLabel } from './lib/format';
import { calculatePeriod,effectiveNet,newPayPeriod,paidAmount } from './lib/business';
import type { Page } from './types';
import { ActionButton, HelpScope, useManualRequest } from './components/Help';
import { UserManual } from './components/UserManual';
import { priceLabel } from './lib/business';
import { lowReserveProducts, stockBreakdown, stockBreakdownText } from './lib/stock-display';
import { errorHelp } from './lib/help';
import { HelpTip } from './components/Help';
import type { QuantityView } from './components/ProductStockOverview';
import { useResolutionRequest } from './components/ActionFeedback';
import type { ResolutionTarget } from './lib/action-feedback';
import { busyProblem } from './lib/action-feedback';
import { ResolutionWorkspace } from './components/ResolutionWorkspace';
import { FirstLoginPassword } from './components/FirstLoginPassword';

const navigation = [
  { id: 'dashboard', label: 'Tableau de bord', icon: LayoutDashboard },
  { id: 'daily', label: 'Fiche du jour', icon: ClipboardList },
  { id: 'team', label: 'Personnel', icon: Users },
  { id: 'products', label: 'Catalogue produits', icon: Wine },
  { id: 'stock', label: 'Stock & inventaire', icon: Package },
  { id: 'manager', label: 'Compte du gérant', icon: Store },
  { id: 'debts', label: 'Dettes & manquants', icon: Wallet },
  { id: 'punishments', label: 'Punitions', icon: ShieldCheck },
  { id: 'payroll', label: 'Salaires', icon: BookOpen },
  { id: 'reports', label: 'Rapports', icon: ChartNoAxesCombined },
  { id: 'corrections', label: 'Corrections · 5 h', icon: RefreshCw },
] as const;
const roles = { admin: 'Administrateur', manager: 'Gérant', pending: 'Accès en attente' };
export function App() {
  const store = useStore(); const { data, profile, demo, loading, error, online, pending, needsAuthentication, passwordChangeRequired } = store;
  const [page, setPage] = useState<Page>('dashboard'); const [date, setDate] = useState(today);
  const [selectedManagerId, setSelectedManagerId] = useState('');
  const [quantityView, setQuantityView] = useState<QuantityView>({ period: 'day' });
  const [modal, setModal] = useState<ModalState | null>(null); const [sidebar, setSidebar] = useState(false);
  const [toast, setToast] = useState(''); const [search, setSearch] = useState(false); const [query, setQuery] = useState('');
  const [notifications, setNotifications] = useState(false); const [help, setHelp] = useState(false);
  const [manualSection, setManualSection] = useState('start');
  useManualRequest(section => { setManualSection(section); setHelp(true); });
  const [reconnecting, setReconnecting] = useState(false);
  const [resolutions, setResolutions] = useState<{ id: number; target: ResolutionTarget }[]>([]);
  const nextResolution = useRef(0);
  useResolutionRequest(target => {
    if ('manual' in target) { setManualSection(target.manual); setHelp(true); }
    else if ('reconnect' in target) setReconnecting(true);
    else { const id = nextResolution.current++; setResolutions(current => [...current, { id, target }]); }
  });
  const serviceWorker = useRef<ServiceWorkerRegistration | undefined>(undefined);
  const openedBulletin=useRef('');
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      serviceWorker.current = registration;
      if (navigator.onLine) void registration?.update().catch(() => undefined);
    },
  });
  useEffect(() => {
    const checkForUpdate = () => {
      if (navigator.onLine && document.visibilityState === 'visible') void serviceWorker.current?.update().catch(() => undefined);
    };
    window.addEventListener('online', checkForUpdate);
    document.addEventListener('visibilitychange', checkForUpdate);
    return () => { window.removeEventListener('online', checkForUpdate); document.removeEventListener('visibilitychange', checkForUpdate); };
  }, []);
  const notify = (text: string) => setToast(text);
  const navigate = (next: Page) => { setPage(next); setSidebar(false); setSearch(false); window.scrollTo(0, 0); };
  const toastError = /^(Le téléchargement|L’export|Le document).*(échoué|n’a pas pu)/.test(toast);
  useEffect(() => { if (!toast || toastError) return; const timer = setTimeout(() => setToast(''), 4500); return () => clearTimeout(timer); }, [toast, toastError]);
  useEffect(() => { const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); setSearch(v => !v); } if (e.key === 'Escape') setSidebar(false); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []);
  useEffect(() => {
    setModal(null); setNotifications(false); setSearch(false); setSidebar(false); setResolutions([]);
    setPage('dashboard');
    setSelectedManagerId('');
    setQuantityView({ period: 'day' });
  }, [profile?.id, profile?.role]);
  useEffect(()=>{const id=new URLSearchParams(window.location.search).get('bulletin');if(!id||openedBulletin.current===id||!profile)return;const slip=[...(data.payslips||[]),...(data.payslipArchives||[])].find(s=>s.id===id);if(slip){openedBulletin.current=id;setPage('payroll');setModal({type:'payroll',id:slip.snapshot.employee.id,month:slip.snapshot.period.month,slip:id});}},[data.payslips,data.payslipArchives,profile]);
  const updateNotice = needRefresh ? <div className="update-banner" role="status">Une nouvelle version est disponible.<Button onClick={() => void updateServiceWorker(true)}>Mettre à jour</Button></div> : null;
  if (loading) return <><div className="loading-screen"><span className="brand-icon"><Wine size={30} /></span><h1>Comptoir<span>.</span></h1><p>Votre bar prend place…</p><span className="loader" /></div>{updateNotice}</>;
  if (passwordChangeRequired) return <><FirstLoginPassword />{updateNotice}</>;
  if (!profile || !['admin', 'manager'].includes(profile.role)) return <HelpScope value="start"><Login error={error} />{updateNotice}{help && <UserManual initialSection={manualSection} close={() => setHelp(false)} />}{reconnecting && <Reconnect close={() => setReconnecting(false)} />}</HelpScope>;
  const currentLabel = page === 'settings' ? 'Paramètres' : navigation.find(n => n.id === page)?.label;
  const managers = [profile, ...store.profiles.filter(account => account.id !== profile.id)].filter(account => account.role === 'manager' || (account.id === profile.id && account.role === 'admin' && data.connectedManagerVersion === 1));
  const managerId = profile.role === 'manager' ? profile.id : managers.find(account => account.id === selectedManagerId)?.id || managers.find(account => data.managerLedger.some(entry => entry.managerId === account.id))?.id || managers[0]?.id || '';
  const managerSelection = { managerId, managers, setManagerId: setSelectedManagerId, quantityView, setQuantityView };
  const lowStock = lowReserveProducts(data);
  const previousMonth=shiftDate(`${today().slice(0,7)}-01`,-1).slice(0,7);
  const salaryPeriods=[...(data.payPeriods||[]),...data.employees.filter(e=>e.salary>0&&e.hiredOn.slice(0,7)<=previousMonth&&(!e.departedOn||e.departedOn.slice(0,7)>=previousMonth)&&!data.payPeriods?.some(p=>p.employeeId===e.id&&p.month===previousMonth)&&!data.payrolls.some(p=>p.employeeId===e.id&&p.month===previousMonth)).map(e=>calculatePeriod(data,newPayPeriod(data,e,previousMonth,`preview-${e.id}`)))];
  const salaryAlerts=profile.role==='admin'?salaryPeriods.map(p=>p.status==='open'?calculatePeriod(data,p):p).filter(p=>p.endsOn<today()&&paidAmount(data,p)<effectiveNet(data,p)&&p.scheduledOn<=shiftDate(today(),2)):[];
  const visibleNavigation = navigation;
  return <HelpScope value={page}><div className="app-shell">
    <a className="skip-link" href="#main-content">Aller au contenu</a>
    {sidebar && <ActionButton className="sidebar-overlay" aria-label="Fermer le menu" onClick={() => setSidebar(false)} />}
    <aside className={`sidebar ${sidebar ? 'is-open' : ''}`}>
      <ActionButton className="brand" onClick={() => navigate('dashboard')} aria-label="Comptoir, accueil"><span className="brand-icon"><Wine size={24} strokeWidth={1.8} /></span><span>comptoir<span className="brand-dot">.</span></span><span className="brand-caption">LA GESTION, AU CLAIR.</span></ActionButton>
      <ActionButton className="bar-switcher" onClick={() => { if (profile.role === 'admin') navigate('settings'); else setHelp(true); }}><span className="bar-icon"><Store size={19} /></span><span><strong>{data.settings.barName}</strong><small>{data.settings.location}</small></span><ChevronDown size={15} /></ActionButton>
      <div className="nav-label">VOTRE ESPACE</div>
      <nav aria-label="Navigation principale">{visibleNavigation.map(({ id, label, icon: Icon }) => <ActionButton key={id} className={`nav-item ${page === id ? 'active' : ''}`} aria-label={label} help={{ title: label, body: `Ouvre l’espace ${label}. Consultez son chapitre pour connaître les étapes, les droits et les contrôles à effectuer.`, section: id }} aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}><Icon size={19} strokeWidth={1.7} /><span>{label}</span>{id === 'debts' && data.debts.some(d => d.balance > 0) && <span className="nav-count">{data.debts.filter(d => d.balance > 0).length}</span>}{page === id && <span className="nav-active-dot" />}</ActionButton>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-support"><span><ShieldCheck size={19} /></span><strong>Proche de votre bar.<br />Même à distance.</strong><p>L’essentiel pour gérer<br />en toute sérénité.</p><ActionButton onClick={() => setHelp(true)}>Découvrir le guide <ArrowIcon /></ActionButton></div><div className="sidebar-secondary">{profile.role === 'admin' && <ActionButton className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => navigate('settings')}><Settings size={18} /><span>Paramètres</span></ActionButton>}<ActionButton className="nav-item" onClick={() => setHelp(true)}><CircleHelp size={18} /><span>Aide & prise en main</span></ActionButton></div><div className="sidebar-version"><span className="tiny-dot" />Comptoir v1.0<span>Fait pour votre quotidien</span></div></div>
    </aside>
    <div className="main-shell"><header className="topbar"><div className="breadcrumb"><ActionButton className="icon-button mobile-menu" aria-label="Ouvrir le menu" onClick={() => setSidebar(true)}><Menu size={22} /></ActionButton><span className="breadcrumb-home">Espace de gestion</span><ChevronRight size={13} className="breadcrumb-home" /><strong>{currentLabel}</strong></div><div className="topbar-actions"><ActionButton className="global-search" onClick={() => setSearch(true)}><Search size={16} /><span>Rechercher…</span><kbd>⌘ K</kbd></ActionButton><span className={`connection-status ${!online ? 'offline' : ''}`}>{online ? <CloudCheck size={15} /> : <WifiOff size={15} />}<span>{demo ? 'Mode démo' : !online ? 'Hors connexion' : pending.length ? `${pending.length} en attente` : 'Connecté'}</span></span><ActionButton className="notification-button icon-button" aria-label="Voir les notifications" onClick={() => setNotifications(true)}><Bell size={19} /><i /></ActionButton><div className="topbar-divider" /><ActionButton className="profile-button" onClick={() => setModal({ type: 'account' })}><Avatar name={profile.name} color="#e8e5de" /><span><strong>{profile.name}</strong><small>{roles[profile.role]}</small></span><ChevronDown size={13} /></ActionButton></div></header>
      <main id="main-content" className="main-content">
        <ErrorMessage error={error} variant="banner"><ActionButton onClick={() => void store.sync()}>Réessayer</ActionButton></ErrorMessage>
        {!demo && data.calculationVersion !== 3 && <div className="status-banner"><CircleHelp size={17} /><span>La base attend la mise à jour « saisie en montants ». Les nouvelles opérations du comptoir seront disponibles après son installation.</span></div>}
        {!demo && data.dailyControlVersion !== 1 && <div className="status-banner"><CircleHelp size={17} /><span>La base attend la mise à jour « pointage, embauches et stock par famille ». Après publication, l’administrateur doit exécuter supabase/livraison_complete.sql dans Supabase SQL Editor.</span></div>}
        {!demo && data.dailyControlVersion === 1 && data.dailyReceiptVersion !== 1 && <div className="status-banner"><CircleHelp size={17} /><span>La saisie directe cash, Momo et manquant attend la dernière mise à jour du fichier SQL complet.</span></div>}
        {!online && <div className="status-banner"><WifiOff size={17} /><span>Hors connexion : vous pouvez travailler. Vos opérations sont enregistrées sur cet appareil et seront synchronisées au retour d’Internet.</span></div>}
        {!demo && online && needsAuthentication && <div className="status-banner"><ShieldCheck size={17} /><span>Vos données locales sont disponibles. Reconnectez-vous pour envoyer vos opérations et recevoir celles de l’équipe.</span><ActionButton onClick={() => setReconnecting(true)}>Se reconnecter</ActionButton></div>}
        {!!pending.length && <div className="status-banner"><RefreshCw size={17} /><span>{pending.length} opération(s) en attente. Les totaux incluent les opérations locales applicables, à confirmer par le serveur.</span><ActionButton onClick={() => setModal({ type: 'queue' })}>Vérifier</ActionButton></div>}
        {page === 'dashboard' ? <Dashboard {...managerSelection} date={date} setDate={setDate} navigate={navigate} open={setModal} notify={notify} /> : <Pages {...managerSelection} page={page} date={date} setDate={setDate} open={setModal} notify={notify} />}
      </main>
    </div>
    {modal && <Forms modal={modal} date={date} close={() => setModal(null)} open={setModal} notify={notify} />}
    {toast && <div className={`toast ${toastError ? 'toast-error' : ''}`} role={toastError ? 'alert' : 'status'}><span>{toastError ? <CircleHelp size={17} /> : <Check size={17} />}</span>{toast}{toastError && <HelpTip content={errorHelp(toast, page)} />}<ActionButton aria-label="Fermer la notification" onClick={() => setToast('')}><X size={16} /></ActionButton></div>}
    {updateNotice}
    {resolutions.map(resolution => <ResolutionWorkspace key={resolution.id} target={resolution.target} notify={notify} close={() => setResolutions(current => current.filter(item => item.id !== resolution.id))} />)}
    {reconnecting && <Reconnect close={() => setReconnecting(false)} />}
    {search && <Modal title="Retrouvez l’essentiel" description="Une serveuse, un produit ou un espace de travail." onClose={() => setSearch(false)}><div className="modal-body"><SearchInput value={query} onChange={setQuery} placeholder="Que recherchez-vous ?" /><div className="search-results">{visibleNavigation.filter(n => n.label.toLowerCase().includes(query.toLowerCase())).map(n => <ActionButton key={n.id} onClick={() => navigate(n.id)}><n.icon size={18} /><span>{n.label}<small>Espace de travail</small></span><ChevronRight size={15} /></ActionButton>)}{query && data.employees.filter(e => e.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5).map(e => <ActionButton key={e.id} onClick={() => { setSearch(false); setModal({ type: 'employee-detail', id: e.id }); }}><Avatar name={e.name} size="sm" color={e.color} /><span>{e.name}<small>Personnel</small></span><ChevronRight size={15} /></ActionButton>)}{query && data.products.filter(p => p.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5).map(p => <ActionButton key={p.id} onClick={() => navigate('products')}><Wine size={18} /><span>{p.name}<small>{priceLabel(p)} · {stockBreakdownText(p, data.reserveVersion)}</small></span><ChevronRight size={15} /></ActionButton>)}</div></div></Modal>}
    {notifications && <Modal title="Vos notifications" description="Les points à suivre pour votre établissement." onClose={() => setNotifications(false)}><div className="modal-body notification-list">
      {salaryAlerts.map(p=><ActionButton key={p.id} onClick={()=>{setNotifications(false);setModal({type:'payroll',id:p.employeeId,month:p.month});}}><span className="attention-icon tint-rose"><Wallet size={20}/></span><span><strong>{p.scheduledOn<today()?'Salaire en retard':p.scheduledOn===shiftDate(today(),2)?'Salaire à payer dans 2 jours':'Salaire bientôt à payer'} · {data.employees.find(e=>e.id===p.employeeId)?.name}</strong><small>À payer le {dateLabel(p.scheduledOn)} · reste {fcfa(effectiveNet(data,p)-paidAmount(data,p))}</small></span></ActionButton>)}
      {lowStock.map(p => <ActionButton key={p.id} onClick={() => { setNotifications(false); navigate('stock'); }}><span className="attention-icon tint-orange"><Package size={20} /></span><span><strong>{stockBreakdown(p, data.reserveVersion).badge || 'Stock bas'} : {p.name}</strong><small>{stockBreakdownText(p, data.reserveVersion)} · seuil de réserve {p.threshold}</small></span><ChevronRight size={16} /></ActionButton>)}{data.debts.filter(d => d.balance >= data.settings.shortageAlert).slice(0, 5).map(d => <ActionButton key={d.id} onClick={() => { setNotifications(false); navigate('debts'); }}><span className="attention-icon tint-rose"><Wallet size={20} /></span><span><strong>{data.employees.find(e => e.id === d.employeeId)?.name}</strong><small>{fcfa(d.balance)} à régulariser</small></span><ChevronRight size={16} /></ActionButton>)}<p className="muted">Ces alertes sont calculées à partir des données enregistrées.</p></div></Modal>}
    {help && <UserManual key={manualSection} initialSection={manualSection} legacy={data.featureVersion !== 4} close={() => setHelp(false)} />}
  </div></HelpScope>;
}
function ArrowIcon() { return <ChevronRight size={14} />; }
function Login({ error: initialError }: { error: string }) {
  const { signIn, signOut, sync, online, authNotice } = useStore(); const [identifier, setIdentifier] = useState(''); const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  return <div className="login-page">
    <div className="login-aside"><span className="brand-icon"><Wine size={36} /></span><h1>Votre bar.<br />Votre équipe.<br /><span>L’esprit tranquille.</span></h1><p>À Pobè comme à Cotonou, gardez le fil de votre activité avec Comptoir.</p><span className="login-footer">COMPTOIR · LA GESTION, AU CLAIR.</span></div>
    <div className="login-content"><form onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await signIn(identifier, password); } catch (err) { setError((err as Error).message); } finally { setBusy(false); } }}>
      <Badge>Votre espace de gestion</Badge><h2>Heureux de vous retrouver.</h2><p>Connectez-vous pour suivre votre établissement.</p>
      <Field label="Nom d’utilisateur ou adresse e-mail"><Input type="text" autoComplete="username" value={identifier} onChange={e => setIdentifier(e.target.value)} required placeholder="Ex. robert ou vous@exemple.com" /></Field>
      <Field label="Mot de passe"><Input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required placeholder="Votre mot de passe" /></Field>
      {authNotice && <div className="success-box" role="status">{authNotice}</div>}
      <ErrorMessage error={error || initialError} />
      <Button type="submit" disabled={busy}>{busy ? 'Ouverture…' : online ? 'Se connecter' : 'Déverrouiller hors connexion'}<ChevronRight size={16} /></Button>
      {online && <Button type="button" variant="secondary" blocked={busy ? busyProblem : (!identifier || !password) && { title: 'Identifiants manquants', reason: 'Votre nom d’utilisateur (ou adresse e-mail) et votre mot de passe sont nécessaires pour ouvrir les données locales.', steps: ['Complétez les deux champs de connexion avec les identifiants de la dernière connexion en ligne sur cet appareil.'] }} onClick={async () => { setBusy(true); setError(''); try { await signIn(identifier, password, true); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}>Ouvrir les données locales</Button>}
      {initialError && <><Button type="button" variant="secondary" disabled={busy} onClick={() => void sync()}>Vérifier mon accès</Button><Button type="button" variant="ghost" disabled={busy} onClick={async () => { try { await signOut(); setError(''); } catch (e) { setError((e as Error).message); } }}>Changer de compte</Button></>}
      <p className="login-help">Votre compte est créé par l’administrateur. Le gérant reçoit un nom d’utilisateur et un mot de passe temporaire, qu’il remplace lui-même à sa première connexion. Après une première connexion en ligne sur cet appareil, votre mot de passe permet aussi d’ouvrir vos données sans Internet, pendant 30 jours.</p>
      <Button type="button" variant="ghost" icon={BookOpen} onClick={() => window.dispatchEvent(new CustomEvent('comptoir:manual', { detail: { section: 'start' } }))}>Manuel d’utilisation</Button>
    </form></div>
  </div>;
}
function Reconnect({ close }: { close: () => void }) {
  const { signIn } = useStore();
  const [identifier, setIdentifier] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  return <Modal title="Se reconnecter pour synchroniser" description="Vos opérations locales sont conservées pendant la reconnexion." onClose={() => !busy && close()}>
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await signIn(identifier, password); close(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}>
      <div className="modal-body"><Field label="Nom d’utilisateur ou adresse e-mail"><Input type="text" value={identifier} onChange={e => setIdentifier(e.target.value)} autoComplete="username" required /></Field><Field label="Mot de passe"><Input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required /></Field><ErrorMessage error={error} /></div>
      <div className="form-footer"><Button type="button" variant="secondary" disabled={busy} onClick={close}>Plus tard</Button><Button type="submit" disabled={busy}>{busy ? 'Connexion…' : 'Se connecter'}</Button></div>
    </form>
  </Modal>;
}
