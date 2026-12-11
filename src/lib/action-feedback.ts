import type { Data, Page, Profile } from '../types';
import { managerFamilyBalance } from './domain';
import { dateLabel, fcfa } from './format';
import { errorHelp } from './help';

export type ResolutionTarget =
  | { page: Page; managerId?: string; managerAction?: 'entrust' | 'allocate'; settingsTab?: 'general' | 'accounts' | 'credentials'; date?: string }
  | { modal: 'sheet' | 'closure' | 'queue'; date?: string; managerId?: string }
  | { reconnect: true }
  | { fieldId: string }
  | { manual: string };
export interface ActionProblem {
  title: string;
  reason: string;
  steps: string[];
  action?: { label: string; target: ResolutionTarget };
}
export type Blockage = ActionProblem | (ActionProblem | false | null | undefined)[] | false | null;
export const problemsOf = (blocked?: Blockage): ActionProblem[] => !blocked ? [] : Array.isArray(blocked) ? blocked.filter((item): item is ActionProblem => !!item) : [blocked];

export const busyProblem: ActionProblem = { title: 'Opération en cours', reason: 'Une opération est déjà en cours de traitement.', steps: ['Attendez la fin du traitement, puis réessayez cette action.'] };
export const demoProblem: ActionProblem = { title: 'Compte de démonstration', reason: 'Les comptes réels et les identifiants ne peuvent pas être modifiés dans la démonstration.', steps: ['Ouvrez le site de votre établissement et connectez-vous avec votre compte administrateur.'], action: { label: 'Consulter le guide de connexion', target: { manual: 'start' } } };
export const noManagerProblem: ActionProblem = { title: 'Aucun compte sélectionné', reason: 'Cette opération doit être rattachée à un compte de gérant.', steps: ['Sélectionnez le compte à consulter. S’il n’existe pas encore, créez un accès dans « Comptes & rôles ».'], action: { label: 'Ouvrir les comptes', target: { page: 'settings', settingsTab: 'accounts' } } };

export function invalidFieldProblem(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): ActionProblem {
  const label = control.getAttribute('data-field-label') || control.getAttribute('aria-label') || control.labels?.[0]?.textContent || 'Champ à compléter';
  const validity = control.validity;
  let correction = 'Corrigez la valeur saisie selon le format demandé.';
  if (validity.valueMissing) correction = 'Renseignez ce champ obligatoire.';
  else if (validity.typeMismatch) correction = control.type === 'email' ? 'Saisissez une adresse e-mail complète, par exemple nom@exemple.com.' : 'Utilisez le format demandé pour ce champ.';
  else if (validity.rangeUnderflow) correction = `Saisissez une valeur supérieure ou égale à ${control.getAttribute('min')}.`;
  else if (validity.rangeOverflow) correction = `Saisissez une valeur inférieure ou égale à ${control.getAttribute('max')}.`;
  else if (validity.tooShort) correction = `Saisissez au moins ${control.getAttribute('minlength')} caractères.`;
  else if (validity.tooLong) correction = `Limitez la saisie à ${control.getAttribute('maxlength')} caractères.`;
  else if (validity.stepMismatch || validity.badInput) correction = 'Saisissez un nombre valide en respectant le pas indiqué. Les montants en FCFA et les quantités doivent être entiers.';
  return { title: 'Champ à corriger', reason: `Le champ « ${label} » empêche l’enregistrement.`, steps: [correction], ...(control.id ? { action: { label: 'Corriger ce champ', target: { fieldId: control.id } } } : {}) };
}

export function creditProblems(allowed: boolean, count: number, admin: boolean): ActionProblem[] {
  return problemsOf([!allowed && { title: 'Crédits désactivés', reason: 'Les ventes à crédit sont désactivées dans les paramètres de l’établissement.', steps: [admin ? 'Vérifiez le réglage « Ventes à crédit » dans les paramètres avant d’ajouter une dette client.' : 'Demandez à l’administrateur de vérifier le réglage « Ventes à crédit ».'], ...(admin ? { action: { label: 'Ouvrir les paramètres', target: { page: 'settings' as const } } } : {}) },
    count >= 20 && { title: 'Limite de clients atteinte', reason: 'Une fiche peut contenir au maximum 20 dettes clients.', steps: ['Complétez les lignes existantes ou retirez une ligne inutile avant d’en ajouter une autre.'] }]);
}

export function synchronizationProblems(online: boolean, needsAuthentication: boolean): ActionProblem[] {
  return problemsOf([!online && { title: 'Connexion nécessaire', reason: 'L’envoi des opérations nécessite une connexion Internet.', steps: ['Rétablissez Internet, puis relancez la synchronisation. Les opérations en attente restent sur cet appareil.'] },
    needsAuthentication && { title: 'Session à renouveler', reason: 'Votre session doit être renouvelée pour envoyer les opérations.', steps: ['Reconnectez-vous avec le même compte, puis relancez la synchronisation.'], action: { label: 'Se reconnecter', target: { reconnect: true as const } } }]);
}

export function closedDayProblem(date: string): ActionProblem {
  return { title: 'Journée clôturée', reason: `La journée du ${dateLabel(date)} est clôturée : ses saisies sont verrouillées.`, steps: ['Consultez le point enregistré. Pour une nouvelle saisie, choisissez une journée ouverte ; pour corriger cette journée, demandez une régularisation à l’administrateur.'], action: { label: 'Consulter le point enregistré', target: { modal: 'closure', date } } };
}

export function productLineProblem(data: Data, selectedIds: string[]): ActionProblem | null {
  const remaining = data.products.filter(product => !selectedIds.includes(product.id));
  if (remaining.some(product => product.stock > 0)) return null;
  if (!data.products.length) return { title: 'Catalogue vide', reason: 'Aucun produit n’est encore enregistré.', steps: ['Ajoutez les produits et leurs tarifs dans le catalogue avant de les sélectionner.'], action: { label: 'Ouvrir le catalogue', target: { page: 'products' } } };
  if (!remaining.length) return { title: 'Produits déjà ajoutés', reason: 'Tous les produits du catalogue figurent déjà dans cette saisie.', steps: ['Modifiez la quantité sur la ligne du produit concerné.'] };
  return { title: 'Aucun autre produit disponible', reason: 'Les produits qui restent à ajouter ont un stock nul.', steps: ['Vérifiez le stock et enregistrez les livraisons réellement reçues avant de réessayer.'], action: { label: 'Vérifier le stock', target: { page: 'stock' } } };
}

export function managerStockProblems(data: Data, manager: Pick<Profile, 'id' | 'name'>, total: number, admin: boolean, other?: number, checkFamilies = true): ActionProblem[] {
  const balance = managerFamilyBalance(data, manager.id);
  const result: ActionProblem[] = [];
  if (total > balance.merchandise) result.push({ title: 'Marchandise confiée insuffisante', reason: `Le compte « ${manager.name} » dispose de ${fcfa(balance.merchandise)} de marchandise confiée encore disponible, pour ${fcfa(total)} déclarés. Il manque ${fcfa(total - balance.merchandise)}.`, steps: ['Vérifiez que le bon compte est sélectionné et que les montants déclarés correspondent au point réel.', admin ? 'Dans « Compte du gérant », enregistrez uniquement les marchandises réellement confiées à ce compte.' : 'Demandez à l’administrateur de vérifier et d’enregistrer les marchandises réellement confiées à votre compte.'], action: { label: admin ? 'Vérifier la marchandise confiée' : 'Consulter mon compte', target: { page: 'manager', managerId: manager.id, ...(admin ? { managerAction: 'entrust' as const } : {}) } } });
  if (checkFamilies && total > 0 && balance.unallocated !== 0) result.push({ title: 'Stock non réparti par famille', reason: `Le compte « ${manager.name} » possède ${fcfa(balance.unallocated)} de marchandise non répartie entre Sobebra et Autres produits, sur un solde total de ${fcfa(balance.merchandise)}.`, steps: [balance.unallocated > 0 ? admin ? 'Dans « Compte du gérant », ouvrez « Répartir le solde non classé » et classez le montant selon le stock réel.' : 'Demandez à l’administrateur de répartir cet ancien stock entre Sobebra et Autres produits.' : 'L’administrateur doit vérifier l’historique du compte pour corriger l’écart de répartition.', 'La répartition classe le solde existant ; elle n’augmente pas la marchandise disponible.'], action: { label: admin && balance.unallocated > 0 ? 'Répartir le stock de ce compte' : 'Consulter le compte du gérant', target: { page: 'manager', managerId: manager.id, ...(admin && balance.unallocated > 0 ? { managerAction: 'allocate' as const } : {}) } } });
  if (checkFamilies && balance.unallocated === 0 && other !== undefined && Number.isSafeInteger(other) && other >= 0 && other <= total) {
    for (const [family, required, available] of [['Sobebra', total - other, balance.sobebra], ['Autres produits', other, balance.other]] as const) {
      if (required > available) result.push({ title: `Stock ${family} insuffisant`, reason: `Le compte « ${manager.name} » dispose de ${fcfa(available)} en ${family}, pour ${fcfa(required)} déclarés.`, steps: ['Vérifiez la valeur attribuée à chaque famille.', admin ? 'Vérifiez les remises de cette famille dans le compte du gérant et enregistrez les marchandises réellement confiées.' : 'Demandez à l’administrateur de vérifier la marchandise confiée dans cette famille.'], action: { label: 'Vérifier le stock par famille', target: { page: 'manager', managerId: manager.id } } });
    }
  }
  return result;
}

// The exact server message stays visible. Only known prerequisites get a direct route.
export function problemForError(message: string, section: string, admin: boolean): ActionProblem {
  const help = errorHelp(message, section);
  const text = message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let target: ResolutionTarget | undefined;
  let label = '';
  if (/5 heures|operation liee|deja change/.test(text)) { target = { page: 'corrections' }; label = 'Consulter les corrections et l’historique'; }
  else if (/session.*expir|reconnectez|reconnecter/.test(text)) { target = { reconnect: true }; label = 'Se reconnecter'; }
  else if (/operations? en attente|synchronisez/.test(text) && section !== 'offline') { target = { modal: 'queue' }; label = 'Vérifier les opérations en attente'; }
  else if (/credit.*desactive/.test(text) && admin) { target = { page: 'settings' }; label = 'Vérifier les ventes à crédit'; }
  else if (/marchandise|repart.*solde|solde.*repart|disponible.*famille/.test(text)) { target = { page: 'manager' }; label = 'Ouvrir le compte du gérant'; }
  else if (/journee.*clotur|point.*deja enregistre|point.*deja valide/.test(text)) { target = { page: 'corrections' }; label = 'Vérifier le délai de correction'; }
  else if (/mise a jour|sql|version|connexion internet|connectez.*internet/.test(text)) { target = { manual: help.section }; label = 'Consulter les étapes du manuel'; }
  else {
    const pages: Record<string, Page> = { daily: 'daily', closure: 'daily', team: 'team', products: 'products', stock: 'stock', manager: 'manager', debts: 'debts', payroll: 'payroll', settings: 'settings', reports: 'reports', punishments: 'punishments' };
    const page = pages[help.section];
    if (page && help.section !== section && (page !== 'settings' || admin)) { target = { page }; label = `Ouvrir ${help.details?.[0]?.value || 'l’espace concerné'}`; }
  }
  return { title: 'Action à corriger', reason: message, steps: [help.body], ...(target ? { action: { label, target } } : {}) };
}
