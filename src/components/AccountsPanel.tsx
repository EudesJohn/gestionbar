import { useState } from 'react';
import { Eye, EyeOff, Plus, ShieldCheck } from 'lucide-react';
import { useStore } from '../store';
import { supabase } from '../lib/supabase';
import type { Profile, Role } from '../types';
import { Avatar, Badge, Button, Empty, ErrorMessage, Field, FormFooter, Input, Modal, SectionTitle, Select } from './ui';
import { busyProblem, demoProblem, synchronizationProblems } from '../lib/action-feedback';

export function AccountsPanel({ notify }: { notify: (message: string) => void }) {
  const { profiles, profile, execute, demo, sync, online, needsAuthentication } = useStore();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [roleChange, setRoleChange] = useState<{ profile: Profile; role: Role } | null>(null);
  if (profile?.role !== 'admin') return null;

  const changeRole = async () => {
    if (!roleChange) return;
    setBusy(true); setError('');
    try {
      const result = await execute({ type: 'profile.role', payload: { id: roleChange.profile.id, role: roleChange.role } });
      notify(result === 'queued' ? 'Changement de rôle conservé en attente de confirmation.' : 'Droits mis à jour.');
      setRoleChange(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <section className="panel">
      <SectionTitle title="Comptes de l’établissement" description="Créez les identifiants de votre équipe et attribuez les droits de chaque personne."
        action={<Button icon={Plus} blocked={demo ? demoProblem : synchronizationProblems(online, needsAuthentication)} onClick={() => setCreating(true)}>Créer un compte</Button>} />
      {demo ? <div className="panel-note"><Badge tone="orange">Démonstration locale</Badge><p>La création de vrais comptes est disponible sur le site connecté à Supabase.</p></div> : <>
        <div className="table-scroll secondary-section"><table><thead><tr><th>Utilisateur</th><th>Accès</th><th>Rôle</th></tr></thead><tbody>
          {profiles.map(p => <tr key={p.id}>
            <td><div className="person-cell"><Avatar name={p.name} size="sm" /><strong>{p.name}{p.id === profile.id ? ' (vous)' : ''}</strong></div></td>
            <td><Badge tone={p.role === 'pending' ? 'orange' : 'green'} dot>{p.role === 'pending' ? 'Sans accès' : 'Actif'}</Badge></td>
            <td><Select aria-label={`Rôle de ${p.name}`} value={p.role} disabled={p.id === profile.id || busy} blocked={busy ? busyProblem : { title: 'Votre propre rôle est protégé', reason: 'Vous ne pouvez pas modifier vos propres droits depuis ce compte.', steps: ['Demandez à un autre administrateur de vérifier votre rôle.'] }} onChange={e => { setError(''); setRoleChange({ profile: p, role: e.target.value as Role }); }}>
               <option value="pending">Sans accès / suspendu</option><option value="manager">Gérant</option><option value="admin">Administrateur</option>
            </Select></td>
          </tr>)}
        </tbody></table></div>
        {!profiles.length && <Empty title="Aucun autre compte" text="Créez le premier accès de votre équipe." />}
        <div className="table-footer"><span><ShieldCheck size={15} />Les droits sont vérifiés à chaque validation.</span><Button variant="ghost" onClick={() => void sync()}>Actualiser</Button></div>
      </>}
      <div className="table-scroll"><table><thead><tr><th>Action</th><th>Administrateur</th><th>Gérant</th></tr></thead><tbody>
        {[
          ['Fiches journalières et personnel', 'Oui', 'Oui'], ['Catalogue et stock central', 'Gestion', 'Lecture sans prix d’achat'],
          ['Marchandise confiée au gérant', 'Gestion', 'Lecture'], ['Dépôts et inventaires du comptoir', 'Oui', 'Son compte'],
          ['Dettes et remboursements', 'Oui', 'Oui'], ['Modification du salaire', 'Oui', 'Non'],
          ['Salaires', 'Paiement', 'Lecture'], ['Annulation de fiche', 'Avec motif', 'Avec motif'],
          ['Créer les comptes et attribuer les rôles', 'Oui', 'Non'],
        ].map(row => <tr key={row[0]}>{row.map((value, i) => <td key={i}>{value}</td>)}</tr>)}
      </tbody></table></div>
    </section>
    {creating && <CreateAccount close={() => setCreating(false)} notify={notify} />}
    {roleChange && <Modal title="Modifier les droits" description={roleChange.profile.name} onClose={() => !busy && setRoleChange(null)}>
      <form onSubmit={e => { e.preventDefault(); void changeRole(); }}><div className="modal-body">
        <p>{roleChange.role === 'admin' ? 'Cette personne aura accès aux salaires, aux paramètres et à la création des comptes.' : roleChange.role === 'pending' ? 'Cette personne ne pourra plus consulter les données ni valider de nouvelles opérations après la vérification de son accès.' : 'Nouveau rôle : gérant, chargé de toute la gestion quotidienne.'}</p>
        <ErrorMessage error={error} />
      </div><FormFooter busy={busy} onClose={() => setRoleChange(null)} label="Confirmer les droits" /></form>
    </Modal>}
  </>;
}

export function CreateAccount({ close, notify, managerOnly = false, onCreated }: { close: () => void; notify: (message: string) => void; managerOnly?: boolean; onCreated?: (id: string) => void }) {
  const { sync } = useStore();
  const [name, setName] = useState(''); const [username, setUsername] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('manager'); const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const accountRole = managerOnly ? 'manager' : role;
  const manager = accountRole === 'manager';
  const accountName = manager ? username.trim() : name.trim();

  const submit = async () => {
    setBusy(true); setError('');
    try {
      if (!navigator.onLine) throw new Error('Connectez-vous à Internet pour créer un compte.');
      const { data: session, error: sessionError } = await supabase!.auth.getSession();
      if (sessionError || !session.session) throw new Error('Votre session a expiré. Reconnectez-vous.');
      const payload = manager ? { username, password, role: accountRole } : { name, email, password, role: accountRole };
      const response = await fetch('/api/accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.session.access_token}` },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.created) { setPassword(''); await sync(); }
        throw new Error(result.error || 'Création impossible. Réessayez.');
      }
      setPassword(''); await sync(); onCreated?.(result.id); close();
      notify(manager ? `Compte gérant de ${accountName} créé. Communiquez le nom d’utilisateur et le mot de passe temporaire : il devra le changer à sa première connexion.` : `Compte de ${accountName} créé. La personne peut se connecter avec les identifiants définis.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Création impossible.'); }
    finally { setBusy(false); }
  };
  return <Modal title={managerOnly ? 'Créer un gérant' : 'Créer un compte'} description={manager ? 'Définissez le nom d’utilisateur et le mot de passe temporaire du gérant.' : 'Définissez les identifiants de connexion de votre collaborateur.'} onClose={() => !busy && close()}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}><div className="modal-body">
      {!managerOnly && <Field label="Rôle"><Select value={accountRole} onChange={e => { setError(''); setRole(e.target.value as Role); }}><option value="manager">Gérant — gestion quotidienne</option><option value="admin">Administrateur — accès complet</option></Select></Field>}
      {managerOnly && <Field label="Rôle"><Select value={accountRole} disabled blocked={{ title: 'Création d’un gérant', reason: 'Cette fenêtre crée un compte avec le rôle Gérant.', steps: ['Pour créer un administrateur, ouvrez « Créer un compte » dans « Comptes & rôles ».'], action: { label: 'Ouvrir les comptes et rôles', target: { page: 'settings', settingsTab: 'accounts' } } }}><option value="manager">Gérant — gestion quotidienne</option></Select></Field>}
      {manager
        ? <Field label="Nom d’utilisateur" hint="La personne se connectera avec ce nom. Les accents, espaces et majuscules sont acceptés à la saisie."><Input value={username} onChange={e => setUsername(e.target.value)} minLength={2} maxLength={150} required autoComplete="off" placeholder="Ex. Robert Adé" /></Field>
        : <><Field label="Nom de l’utilisateur"><Input value={name} onChange={e => setName(e.target.value)} minLength={2} maxLength={150} required autoComplete="off" placeholder="Ex. Robert Adé" /></Field>
          <Field label="Adresse e-mail de connexion"><Input type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={254} required autoComplete="off" placeholder="admin@votrebar.com" /></Field></>}
      <Field label={manager ? 'Mot de passe temporaire' : 'Mot de passe'} hint={manager ? 'Au moins 15 caractères, maximum 72 octets. Le gérant devra le changer lui-même à sa première connexion.' : 'Au moins 15 caractères, maximum 72 octets. Communiquez les identifiants directement à cette personne.'}><Input type={visible ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} minLength={15} maxLength={72} required autoComplete="new-password" /></Field>
      <Button type="button" variant="ghost" icon={visible ? EyeOff : Eye} onClick={() => setVisible(v => !v)}>{visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}</Button>
      {accountRole === 'admin' && <div className="info-box"><ShieldCheck size={18} /><p>Ce compte pourra créer d’autres utilisateurs et gérer les salaires.</p></div>}
      <ErrorMessage error={error} />
    </div><FormFooter busy={busy} onClose={close} label={managerOnly ? 'Créer le gérant' : 'Créer le compte'} /></form>
  </Modal>;
}
