import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { supabase } from './lib/supabase';
import { createDemoData, emptyData,upgradeDemoData } from './lib/seed';
import { allowed, applyCommand } from './lib/domain';
import { mergeVersionFlags } from './lib/snapshot-versions';
import { applyLocalCommand, projectPending, referenceForDebt, resolveCommand } from './lib/offline';
import { uid } from './lib/format';
import { loginEmail } from './lib/account-identity';
import { IDLE_TIMEOUT_MS, SESSION_LIMIT_MS, safeError, sessionDeadline } from './lib/security';
import { addQueue, clearSnapshot, commitSnapshot, deleteQueue, hasOfflineAccess, isVaultUnlocked, listQueue, lockVault, readSnapshot, saveQueuedCommand, saveSnapshot, unlockOfflineVault, unlockVault, updateQueue } from './lib/private-storage';
import type { Snapshot } from './lib/private-storage';
import type { Command, Data, Profile, QueuedCommand } from './types';

const demoProfile: Profile = { id: 'demo-admin', name: 'Eudes Johnson', role: 'admin' };
const demoProfiles: Profile[] = [demoProfile, { id: 'demo-manager', name: 'Robert Gérant', role: 'manager' }];
interface Store {
  data: Data; profile: Profile | null; profiles: Profile[]; loading: boolean; busy: boolean;
  online: boolean; demo: boolean; pending: QueuedCommand[]; error: string; needsAuthentication: boolean;
  execute: (c: Command) => Promise<'saved' | 'queued'>; sync: () => Promise<void>; discard: (id: string) => Promise<void>; retry: (id: string) => Promise<void>;
  signIn: (identifier: string, password: string, local?: boolean) => Promise<void>; signOut: () => Promise<void>;
  passwordChangeRequired: boolean; authNotice: string; changeInitialPassword: (password: string) => Promise<void>;
}
const Context = createContext<Store | null>(null);
const activityKey = (id: string) => `comptoir-activity-${id}`;
const ownerKey = 'comptoir-local-owner';
const unlockKey = 'comptoir-local-unlocked-at';
class RemoteError extends Error {
  constructor(readonly detail: string, readonly status: number, readonly code?: string) { super(safeError(detail)); }
}
const expired = (e: unknown) => e instanceof RemoteError && (/SESSION_EXPIRED|JWT expired|Invalid JWT/i.test(e.detail) || e.status === 401);
const denied = (e: unknown) => e instanceof RemoteError && !expired(e) && (e.status === 403 || /SESSION_REVOKED|attribution d’un rôle/.test(e.detail));
const transient = (e: unknown) => e instanceof RemoteError && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Data>(emptyData);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState<QueuedCommand[]>([]);
  const [error, setError] = useState('');
  const [needsAuthentication, setNeedsAuthentication] = useState(false);
  const [passwordChangeRequired, setPasswordChangeRequired] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const stateRef = useRef({ data, profile });
  const base = useRef<Snapshot | undefined>(undefined);
  const lock = useRef(false); const owner = useRef(''); const generation = useRef(0);
  const operationTail = useRef(Promise.resolve()); const operationCount = useRef(0);
  const changingAuth = useRef(false); const authenticated = useRef(false); const expiresAt = useRef(0);
  const broadcast = useRef<BroadcastChannel | null>(null);
  const refreshRequested = useRef(false);

  const clearView = useCallback(() => {
    const cleared = emptyData(); base.current = undefined; stateRef.current = { data: cleared, profile: null };
    setData(cleared); setProfile(null); setProfiles([]); setPending([]);
  }, []);
  const showSnapshot = useCallback(async (snapshot: Snapshot, who: string) => {
    const list = await listQueue(who);
    if (owner.current !== who) return;
    base.current = snapshot;
    const projected = projectPending(snapshot.data, list, snapshot.profile);
    stateRef.current = { data: projected.data, profile: snapshot.profile };
    setData(projected.data); setProfile(snapshot.profile); setProfiles(snapshot.profiles);
    setPending(list.map(item => { const b = projected.blockedItems.find(x => x.id === item.id); return b ? { ...item, error: b.error } : item; }));
  }, []);
  const setAuthentication = useCallback((ready: boolean) => { authenticated.current = ready; setNeedsAuthentication(!ready); }, []);
  const signOut = useCallback(async () => {
    if (!supabase || changingAuth.current) return;
    changingAuth.current = true;
    const who = owner.current;
    owner.current = ''; generation.current++; clearView(); setError(''); setAuthentication(false); setPasswordChangeRequired(false);
    sessionStorage.removeItem(ownerKey); sessionStorage.removeItem(unlockKey);
    if (who) { sessionStorage.removeItem(activityKey(who)); await lockVault(who, { preserveSnapshot: true }); }
    try {
      if (navigator.onLine) { await supabase.rpc('revoke_current_session'); await supabase.auth.signOut({ scope: 'local' }); }
    } finally {
      const project = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];
      sessionStorage.removeItem(`sb-${project}-auth-token`);
      changingAuth.current = false; setLoading(false);
    }
  }, [clearView, setAuthentication]);

  const readRemote = useCallback(async (): Promise<Snapshot> => {
    const { data: result, error: rpcError, status } = await supabase!.rpc('get_snapshot');
    if (rpcError) throw new RemoteError(rpcError.message, status, rpcError.code);
    const snapshot = result as Snapshot;
    if (!snapshot || !['admin', 'manager'].includes(snapshot.profile.role) || snapshot.data.securityVersion !== 1) {
      throw new RemoteError('Reconnectez-vous pour continuer.', 403);
    }
    return snapshot;
  }, []);
  const handleRemoteError = useCallback(async (e: unknown, who: string) => {
    if (owner.current !== who) return;
    if (denied(e)) {
      await clearSnapshot(who); await signOut();
    } else if (expired(e)) {
      setAuthentication(false);
    } else if (transient(e) || !navigator.onLine) {
      // Simple attente de synchronisation : pas d'alerte rouge, le bandeau
      // hors connexion / en attente suffit et le travail continue.
      setOnline(false); setError(''); return;
    }
    setError(e instanceof Error ? safeError(e.message) : 'L’opération n’a pas pu être terminée. Vos opérations restent enregistrées sur cet appareil.');
  }, [setAuthentication, signOut]);

  // Serialize IndexedDB + RPC writes across tabs as well as within this React tree.
  const exclusive = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    const who = owner.current, token = generation.current;
    const previous = operationTail.current;
    let release!: () => void;
    operationTail.current = new Promise<void>(resolve => { release = resolve; });
    operationCount.current++;
    lock.current = true; setBusy(true);
    try {
      await previous;
      const run = () => {
        if (who !== owner.current || token !== generation.current) throw new Error('Votre session a changé. Reconnectez-vous avant de valider.');
        return action();
      };
      if (navigator.locks) return await navigator.locks.request(`comptoir:${who}`, run);
      return await run();
    } finally {
      operationCount.current--; lock.current = operationCount.current > 0;
      setBusy(lock.current); release();
    }
  }, []);

  const synchronize = useCallback(async () => {
    const who = owner.current; const token = generation.current;
    if (!supabase || !navigator.onLine || !who || !authenticated.current || !base.current) return;
    setError('');
    try {
      if (Date.now() - Number(sessionStorage.getItem(activityKey(who)) || 0) < 90000) {
        const { error: touchError, status } = await supabase.rpc('touch_secure_session');
        if (touchError) throw new RemoteError(touchError.message, status, touchError.code);
      }
      let remote = await readRemote();
      const list = await listQueue(who);
      for (const item of list) {
        if (who !== owner.current || token !== generation.current) return;
        if (item.error) { setError(`Une opération doit être vérifiée : ${safeError(item.error)} Vous pouvez continuer vos autres saisies.`); continue; }
        let command: Command;
        try { command = resolveCommand(item, remote.data); }
        catch (e) { await updateQueue(who, item.id, (e as Error).message); continue; }
        // Never change the payload of a request whose server response may have been lost.
        if (!item.serverCommand) await saveQueuedCommand(who, { ...item, serverCommand: command });
        const { error: rpcError, status } = await supabase.rpc('apply_command', { p_id: item.id, p_command: command });
        if (rpcError) {
          const failure = new RemoteError(rpcError.message, status, rpcError.code);
          if (expired(failure) || denied(failure) || transient(failure)) throw failure;
          await updateQueue(who, item.id, failure.message);
          setError(`Une opération reste à vérifier : ${safeError(failure.message)} Vos autres opérations continuent.`); continue;
        }
        remote = await readRemote();
        if (who !== owner.current || token !== generation.current) return;
        remote.offlineAccess = base.current?.offlineAccess;
        // Snapshot replacement and acknowledgement are atomic, including after a browser crash.
        await commitSnapshot(who, remote, [item.id]);
        base.current = remote;
      }
      if (who !== owner.current || token !== generation.current) return;
      remote.offlineAccess = base.current?.offlineAccess;
      await commitSnapshot(who, remote);
      await showSnapshot(remote, who); setOnline(true);
      broadcast.current?.postMessage({ owner: who });
    } catch (e) {
      await handleRemoteError(e, who);
      if (owner.current === who && base.current) await showSnapshot(base.current, who);
    }
  }, [readRemote, showSnapshot, handleRemoteError]);
  const sync = useCallback(async () => {
    if (lock.current) { refreshRequested.current = true; return; }
    if (changingAuth.current || !navigator.onLine || !authenticated.current) return;
    try { await exclusive(synchronize); } catch (e) { setError((e as Error).message); }
  }, [exclusive, synchronize]);
  useEffect(() => {
    if (!busy && refreshRequested.current) { refreshRequested.current = false; void sync(); }
  }, [busy, sync]);

  const activate = useCallback(async (snapshot: Snapshot, ready: boolean) => {
    const previous = owner.current;
    if (previous && previous !== snapshot.profile.id) await lockVault(previous, { preserveSnapshot: true });
    generation.current++; owner.current = snapshot.profile.id;
    sessionStorage.setItem(ownerKey, owner.current);
    sessionStorage.setItem(unlockKey, String(Date.now()));
    sessionStorage.setItem(activityKey(owner.current), String(Date.now()));
    setAuthentication(ready); setError(''); await showSnapshot(snapshot, owner.current); setLoading(false);
    void navigator.storage?.persist?.().catch(() => undefined);
  }, [showSnapshot, setAuthentication]);

  useEffect(() => {
    let disposed = false;
    const start = async () => {
      try {
        if (!supabase) {
          owner.current = 'demo';
          const cached = await readSnapshot('demo');
          const snapshot = cached ? {...cached,data:upgradeDemoData(cached.data)} : { data: createDemoData(), profile: demoProfile, profiles: demoProfiles };
          await saveSnapshot('demo', snapshot);
          if (!disposed) await showSnapshot(snapshot, 'demo');
          return;
        }
        const project = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];
        localStorage.removeItem(`sb-${project}-auth-token`);
        const who = sessionStorage.getItem(ownerKey) || '';
        if (!who || !isVaultUnlocked(who)) {
          const { data: current } = await supabase.auth.getSession();
          if (!disposed && current.session?.user.user_metadata?.must_change_password === true) setPasswordChangeRequired(true);
          return;
        }
        const last = Number(sessionStorage.getItem(activityKey(who)) || 0);
        const unlocked = Number(sessionStorage.getItem(unlockKey) || 0);
        if (Date.now() - last >= IDLE_TIMEOUT_MS || Date.now() - unlocked >= SESSION_LIMIT_MS) {
          await lockVault(who, { preserveSnapshot: true }); return;
        }
        const cached = await readSnapshot(who);
        if (!cached || !hasOfflineAccess(cached) || disposed) return;
        owner.current = who; await showSnapshot(cached, who); setAuthentication(false);
        if (!navigator.onLine) return;
        const { data: current } = await supabase.auth.getSession();
        if (current.session?.user.id === who) {
          expiresAt.current = sessionDeadline(current.session.access_token);
          setAuthentication(expiresAt.current > Date.now());
        }
      } catch (e) { if (!disposed) setError((e as Error).message); }
      finally { if (!disposed) setLoading(false); }
    };
    void start();
    const listener = supabase?.auth.onAuthStateChange((event) => {
      if (!changingAuth.current && event === 'SIGNED_OUT') setAuthentication(false);
    });
    return () => { disposed = true; listener?.data.subscription.unsubscribe(); };
  }, [showSnapshot, setAuthentication]);

  useEffect(() => {
    const onOnline = () => { setOnline(true); void sync(); };
    const onOffline = () => setOnline(false);
    const visible = () => { if (document.visibilityState === 'visible' && navigator.onLine) void sync(); };
    window.addEventListener('online', onOnline); window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', visible);
    // Catch partial outages and missed websocket notifications without waiting for a network event.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void sync(); }, 30000);
    return () => { clearInterval(timer); window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); document.removeEventListener('visibilitychange', visible); };
  }, [sync]);
  useEffect(() => {
    if (!supabase || !profile || needsAuthentication) return;
    void sync();
    const channel = supabase.channel(`bar-updates:${profile.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'sync_events' }, () => { void sync(); }).subscribe();
    return () => { void supabase!.removeChannel(channel); };
  }, [profile?.id, needsAuthentication, sync]);
  useEffect(() => {
    if (!supabase || !profile || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('comptoir-local-updates'); broadcast.current = channel;
    channel.onmessage = event => {
      if (event.data?.owner !== owner.current || lock.current) return;
      const who = owner.current;
      void readSnapshot(who).then(snapshot => { if (snapshot) return showSnapshot(base.current ? { ...snapshot, data: mergeVersionFlags(snapshot.data, base.current.data) } : snapshot, who); }).catch(() => undefined);
    };
    return () => { channel.close(); broadcast.current = null; };
  }, [profile?.id, showSnapshot]);
  useEffect(() => {
    if (!supabase || !profile) return;
    const who = profile.id;
    const expireIfNeeded = () => {
      const last = Number(sessionStorage.getItem(activityKey(who)) || 0);
      const unlocked = Number(sessionStorage.getItem(unlockKey) || 0);
      if (Date.now() - last >= IDLE_TIMEOUT_MS || Date.now() - unlocked >= SESSION_LIMIT_MS || !base.current || !hasOfflineAccess(base.current)) {
        void signOut().then(() => setError('Application verrouillée. Votre mot de passe permet de la rouvrir, même hors connexion.')); return true;
      }
      if (Date.now() >= expiresAt.current) setAuthentication(false);
      return false;
    };
    const activity = (event: Event) => { if (event.isTrusted && !expireIfNeeded()) sessionStorage.setItem(activityKey(who), String(Date.now())); };
    const timer = window.setInterval(expireIfNeeded, 15000);
    window.addEventListener('pointerdown', activity); window.addEventListener('keydown', activity);
    return () => { clearInterval(timer); window.removeEventListener('pointerdown', activity); window.removeEventListener('keydown', activity); };
  }, [profile?.id, signOut, setAuthentication]);

  const execute = async (command: Command): Promise<'saved' | 'queued'> => exclusive(async () => {
    const who = owner.current;
    // Another tab may have changed the shared queue while this tab was in the background.
    if (supabase) { const cached = await readSnapshot(who); if (cached) await showSnapshot(base.current ? { ...cached, data: mergeVersionFlags(cached.data, base.current.data) } : cached, who); }
    const current = stateRef.current;
    if (!current.profile) throw new Error('Connectez-vous pour continuer.');
    if (!allowed(current.profile, command.type)) throw new Error('Votre rôle ne permet pas cette action.');
    if (supabase && (command.type === 'operation.edit' || command.type === 'operation.delete')) {
      if (current.data.correctionVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
      if (!navigator.onLine || !authenticated.current) throw new Error('Reconnectez-vous avec Internet pour corriger cette opération.');
      if ((await listQueue(who)).length) throw new Error('Synchronisez les opérations en attente avant cette correction.');
      const requestId = uid();
      // Never queue time-limited corrections. The server alone checks the
      // original deadline and acknowledges this exact request atomically.
      let response = await supabase.rpc('apply_command', { p_id: requestId, p_command: command });
      if (response.error && (response.status === 0 || response.status >= 500)) response = await supabase.rpc('apply_command', { p_id: requestId, p_command: command });
      if (response.error) throw new RemoteError(response.error.message, response.status, response.error.code);
      const snapshot = await readRemote();
      snapshot.offlineAccess = base.current?.offlineAccess;
      await commitSnapshot(who, snapshot); await showSnapshot(snapshot, who);
      broadcast.current?.postMessage({ owner: who });
      return 'saved';
    }
    if (supabase && ['day.employee','day.finalize'].includes(command.type) && current.data.dailyReceiptVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && ['manager.entrust','stock.reserve'].includes(command.type) && current.data.featureVersion===4 && current.data.reserveVersion!==1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type === 'stock.loss' && current.data.lossVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type.startsWith('consignment.') && current.data.consignmentVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && (command.type === 'stock.loss.decide' || command.type === 'consignment.decide') && current.data.approvalVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type === 'manager.inventory' && command.payload.chargeShortage && current.data.inventoryCycleVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && (['employee.approve','employee.reject','attendance.correct','manager.allocate'].includes(command.type) || (command.type === 'employee.create' && current.profile.role === 'manager')) && current.data.dailyControlVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type === 'day.close' && current.data.dailyControlVersion !== 1 && (command.payload.attendance?.length || current.data.dailyControlVersion)) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type === 'sheet.issue' && current.data.dailyCollectionVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && (command.type === 'day.products' || (command.type === 'day.close' && command.payload.collections?.length)) && current.data.dailyCollectionVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && command.type === 'sheet.create' && command.payload.managerAssignment === 'connected' && current.data.connectedManagerVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && (command.type === 'product.create' || command.type === 'product.update') && (command.payload.priceQuantity ?? 1) > 1 && current.data.pricingVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && base.current && !hasOfflineAccess(base.current)) throw new Error('Renouvelez votre accès avec une connexion Internet.');
    if (supabase && (command.type === 'profile.role' || command.type === 'profile.delete' || command.type === 'employee.delete') && (!navigator.onLine || !authenticated.current)) throw new Error('Cette action nécessite une connexion Internet et une session active.');
    if (supabase && (command.type === 'employee.delete' || command.type === 'profile.delete') && current.data.deletionVersion !== 1) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (supabase && (command.type.startsWith('manager.') || (command.type === 'sheet.create' && command.payload.mode === 'amount')) && current.data.calculationVersion !== 3) throw new Error('Actualisez l’application ou reconnectez-vous pour continuer.');
    if (!supabase) {
      const next = applyCommand(current.data, command, current.profile);
      const snapshot = { data: next, profile: current.profile, profiles: demoProfiles };
      await saveSnapshot('demo', snapshot); await showSnapshot(snapshot, 'demo'); return 'saved';
    }
    const list = await listQueue(who);
    // Une ancienne opération refusée ne paralyse plus les actions
    // indépendantes : la nouvelle action est vérifiée ci-dessous sur les
    // données projetées sans l'opération refusée.
    const createdAt = new Date(Math.max(Date.now(), Date.parse(list.at(-1)?.createdAt || '') + 1 || 0)).toISOString();
    const item: QueuedCommand = { id: uid(), command, createdAt };
    if (command.type === 'debt.settle' && !base.current!.data.debts.some(d => d.id === command.payload.id)) {
      const debt = current.data.debts.find(d => d.id === command.payload.id);
      if (debt) item.debtReference = referenceForDebt(current.data, debt);
    }
    if (command.type !== 'profile.role' && command.type !== 'profile.delete') applyLocalCommand(current.data, item, current.profile);
    await addQueue(who, item); await showSnapshot(base.current!, who);
    broadcast.current?.postMessage({ owner: who });
    if (navigator.onLine && authenticated.current) await synchronize();
    if (owner.current !== who) throw new Error('L’accès a été refusé. Votre opération reste conservée sur cet appareil.');
    return (await listQueue(who)).some(q => q.id === item.id) ? 'queued' : 'saved';
  });

  const signIn = async (identifier: string, password: string, local = false) => {
    if (!supabase) return;
    if (lock.current || changingAuth.current) throw new Error('Une opération est en cours. Veuillez patienter.');
    changingAuth.current = true;
    try {
      setAuthentication(false); setAuthNotice('');
      const email = loginEmail(identifier);
      if (local || !navigator.onLine) { const cached = await unlockOfflineVault(email, password); await activate(cached, false); return; }
      const { data: login, error: loginError } = await supabase.auth.signInWithPassword({ email, password });
      if (loginError || !login.user || !login.session) throw new Error('Connexion impossible. Vérifiez vos identifiants ou ouvrez les données locales si Internet est indisponible.');
      if (login.user.user_metadata?.must_change_password === true) {
        owner.current = ''; generation.current++; clearView();
        sessionStorage.removeItem(ownerKey); sessionStorage.removeItem(unlockKey);
        setPasswordChangeRequired(true); setLoading(false);
        return;
      }
      await unlockVault(login.user.id, password);
      let remote: Snapshot;
      try { remote = await readRemote(); }
      catch (e) {
        if (denied(e)) await clearSnapshot(login.user.id);
        await lockVault(login.user.id, { preserveSnapshot: true }); throw e;
      }
      const list = await listQueue(login.user.id);
      let cached: Snapshot | undefined;
      try { cached = await readSnapshot(login.user.id); } catch { /* A changed password can replace a synced cache, never unsent work. */ }
      if (list.length && !cached) {
        // Older versions removed the synced cache on logout while retaining the outbox.
        // Replay those requests before allowing a locally detected duplicate to be discarded.
        for (const item of list) if (!item.serverCommand && !item.debtReference) await saveQueuedCommand(login.user.id, { ...item, serverCommand: item.command });
      }
      const snapshot = list.length && cached?.profile.role === remote.profile.role
        ? { ...cached, data: mergeVersionFlags(cached.data, remote.data) } : remote;
      snapshot.profile = remote.profile; snapshot.profiles = remote.profiles;
      snapshot.offlineAccess = { email: login.user.email!.toLowerCase(), verifiedAt: Date.now() };
      await saveSnapshot(login.user.id, snapshot);
      expiresAt.current = sessionDeadline(login.session.access_token);
      setOnline(true); await activate(snapshot, true);
    } finally { changingAuth.current = false; if (authenticated.current) void sync(); }
  };

  const changeInitialPassword = useCallback(async (password: string) => {
    if (!supabase) return;
    const { error: updateError } = await supabase.auth.updateUser({ password, data: { must_change_password: false } });
    if (updateError) {
      const detail = updateError.message.toLowerCase();
      if (/same|different|identical/.test(detail)) throw new Error('Choisissez un mot de passe différent du mot de passe temporaire.');
      if (/weak|length|password/.test(detail)) throw new Error('Le nouveau mot de passe n’a pas été accepté. Utilisez au moins 15 caractères, différents du mot de passe temporaire.');
      throw new Error('Le changement de mot de passe a échoué. Vérifiez votre connexion et réessayez.');
    }
    try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* The password change already revoked server sessions. */ }
    const project = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];
    sessionStorage.removeItem(`sb-${project}-auth-token`);
    setPasswordChangeRequired(false);
    setAuthNotice('Mot de passe modifié. Connectez-vous maintenant avec votre nouveau mot de passe.');
  }, []);

  const discard = async (id: string) => exclusive(async () => {
    const who = owner.current; const list = await listQueue(who); const row = list.find(q => q.id === id);
    if (!row || !base.current) return;
    const blockedIds = projectPending(base.current.data, list, base.current.profile).blockedItems.map(b => b.id);
    if (!row.error && !blockedIds.includes(id)) return;
    await deleteQueue(who, id); await showSnapshot(base.current, who); setError('');
    broadcast.current?.postMessage({ owner: who });
  });

  const retry = async (id: string) => exclusive(async () => {
    const who = owner.current;
    if (!navigator.onLine || !authenticated.current) throw new Error('Reconnectez-vous avec Internet pour réessayer cette opération.');
    const item = (await listQueue(who)).find(row => row.id === id);
    if (!item?.error || !base.current) return;
    // Preserve the original ID and exact request, including after a lost acknowledgement.
    await updateQueue(who, id, '');
    await synchronize();
  });

  return <Context.Provider value={{ data, profile, profiles, loading, busy, online, demo: !supabase, pending, error, needsAuthentication, execute, sync, discard, retry, signIn, signOut, passwordChangeRequired, authNotice, changeInitialPassword }}>{children}</Context.Provider>;
}
export function useStore() { const store = useContext(Context); if (!store) throw new Error('StoreProvider manquant'); return store; }
