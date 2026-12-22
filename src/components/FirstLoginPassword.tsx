import { useState } from 'react';
import { KeyRound, LogOut, Wine } from 'lucide-react';
import { useStore } from '../store';
import { Badge, Button, ErrorMessage, Field, Input } from './ui';
import { busyProblem } from '../lib/action-feedback';

export function FirstLoginPassword() {
  const { changeInitialPassword, signOut, online } = useStore();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    if (password !== confirmation) { setError('Les deux mots de passe ne correspondent pas.'); return; }
    setBusy(true);
    try { await changeInitialPassword(password); }
    catch (e) { setError(e instanceof Error ? e.message : 'Changement impossible.'); }
    finally { setBusy(false); }
  };
  return <div className="login-page">
    <div className="login-aside"><span className="brand-icon"><Wine size={36} /></span><h1>Votre bar.<br />Votre équipe.<br /><span>L’esprit tranquille.</span></h1><p>À Pobè comme à Cotonou, gardez le fil de votre activité avec Comptoir.</p><span className="login-footer">COMPTOIR · LA GESTION, AU CLAIR.</span></div>
    <div className="login-content"><form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <Badge>Première connexion</Badge><h2>Choisissez votre mot de passe.</h2>
      <p>Votre compte gérant a été créé avec un mot de passe temporaire. Remplacez-le maintenant par un mot de passe personnel que vous seul connaissez. Vous vous reconnecterez ensuite avec ce nouveau mot de passe.</p>
      <Field label="Nouveau mot de passe" hint="Au moins 15 caractères, maximum 72 octets. Une phrase longue est plus facile à retenir."><Input type="password" value={password} onChange={e => setPassword(e.target.value)} minLength={15} maxLength={72} autoComplete="new-password" required /></Field>
      <Field label="Confirmer le nouveau mot de passe"><Input type="password" value={confirmation} onChange={e => setConfirmation(e.target.value)} minLength={15} maxLength={72} autoComplete="new-password" required /></Field>
      {!online && <div className="status-banner"><span>Connectez-vous à Internet pour enregistrer votre nouveau mot de passe.</span></div>}
      <ErrorMessage error={error} />
      <Button type="submit" disabled={busy || !online} blocked={busy ? busyProblem : !online ? { title: 'Connexion requise', reason: 'Le changement du mot de passe temporaire nécessite Internet.', steps: ['Rétablissez la connexion puis réessayez.'] } : undefined}>{busy ? 'Enregistrement…' : 'Enregistrer mon mot de passe'}<KeyRound size={16} /></Button>
      <Button type="button" variant="secondary" disabled={busy} icon={LogOut} onClick={() => void signOut()}>Se déconnecter</Button>
    </form></div>
  </div>;
}
