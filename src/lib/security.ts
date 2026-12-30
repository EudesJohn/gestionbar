export const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
export const SESSION_LIMIT_MS = 8 * 60 * 60 * 1000;
export const OFFLINE_ACCESS_MS = 30 * 24 * 60 * 60 * 1000;
const METHODS = new Set(['password', 'totp', 'webauthn']);

// UI helper only. The signed JWT and auth.sessions are independently verified by PostgreSQL.
export function sessionDeadline(token: string): number {
  try {
    const value = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const timestamps = (value.amr || []).filter((method: { method: string; timestamp: number }) => METHODS.has(method.method) && Number.isFinite(method.timestamp)).map((method: { timestamp: number }) => method.timestamp * 1000);
    return timestamps.length ? Math.min(...timestamps) + SESSION_LIMIT_MS : 0;
  } catch { return 0; }
}

export function safeError(message: string): string {
  const text = String(message || '');
  if (/MFA_REQUIRED/.test(text)) return 'Reconnectez-vous pour continuer.';
  if (/SESSION_EXPIRED|SESSION_REVOKED|JWT expired|Invalid JWT/i.test(text)) return 'Votre session a expiré. Reconnectez-vous : vos opérations en attente sont conservées sur cet appareil.';
  if (/RATE_LIMITED|too many requests/i.test(text)) return 'Trop de demandes en peu de temps. Patientez un instant, puis réessayez.';
  if (/query returned no rows|no_data_found|P0002/i.test(text)) return 'Une information nécessaire à cette opération est introuvable. Vérifiez votre connexion, actualisez l’application, puis réessayez : l’opération reste conservée sur cet appareil.';
  if (/postérieur au précédent inventaire/i.test(text)) return 'Ce comptage est daté avant le précédent inventaire. Retirez cette opération refusée, puis refaites le comptage avec la date d’aujourd’hui ou une date après le précédent inventaire.';
  if (/duplicate key|already exists|unique constraint/i.test(text)) return 'Cette opération semble déjà enregistrée. Actualisez l’application pour vérifier avant de réessayer.';
  if (/foreign key|violates|constraint|check constraint/i.test(text)) return 'Les informations saisies ne sont pas cohérentes avec les données existantes. Vérifiez la saisie, puis réessayez.';
  if (/invalid input syntax|invalid uuid|invalid date|out of range/i.test(text)) return 'Une information saisie n’est pas au bon format. Vérifiez la saisie, puis réessayez.';
  if (/failed to fetch|network|load failed|timeout|timed out|connection/i.test(text) && !/[éèêàùç]/.test(text)) return 'La connexion est instable. Vérifiez Internet, puis réessayez : vos opérations restent conservées sur cet appareil.';
  if (/PGRST|relation|schema|does not exist|permission denied|syntax error|function .* does not exist|column .* does not exist/i.test(text)) return 'Cette opération est momentanément indisponible. Actualisez l’application ou reconnectez-vous, puis réessayez.';
  // Messages métier en français : affichés tels quels.
  if (/[éèêàùç]/.test(text) || /\b(votre|vous|le|la|les|de|des|du|une|un|est|sont|avant|après|vérifiez|choisissez|indiquez|reconnectez|actualisez|opération|journée|serveuse|gérant|stock|montant)\b/i.test(text)) return text;
  // Tout le reste (anglais technique, codes bruts) ne doit jamais être montré.
  return 'L’opération n’a pas pu être terminée. Vérifiez votre connexion, actualisez l’application, puis réessayez : vos données sont conservées.';
}
