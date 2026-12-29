import type { Data } from '../types';

/**
 * Reprend les drapeaux de version du snapshot distant frais dans un snapshot
 * local conservé (opérations en attente). Sans cela, un ancien cache sans
 * lossVersion/inventoryCycleVersion masque des fonctions pourtant installées
 * côté serveur et affiche de fausses alertes d'installation.
 * Les versions ne reculent jamais : on garde la plus élevée des deux.
 */
export function mergeVersionFlags<T extends Data>(cached: T, remote: Data): T {
  const merged = { ...cached } as Record<string, unknown>;
  const source = remote as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(source)) {
    if (!key.endsWith('Version') || typeof value !== 'number') continue;
    const current = merged[key];
    if (typeof current !== 'number' || value > current) merged[key] = value;
  }
  // Dates de démarrage liées aux versions : le distant fait foi.
  for (const key of ['attendanceStartsOn', 'dailyReceiptStartsOn']) {
    if (typeof source[key] === 'string' && source[key]) merged[key] = source[key];
  }
  return merged as T;
}
