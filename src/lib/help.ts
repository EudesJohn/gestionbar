import guide from '../content/user-guide.json';

export const guideSections = guide;
export type GuideSectionId = typeof guide[number]['id'];
export interface HelpContent { title: string; body: string; section: string; example?: string }
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, ' ').replace(/\s+/g, ' ').trim();

export function sectionForTitle(title: string, fallback = 'start'): string {
  const text = normalize(title);
  const matches: [RegExp, string][] = [
    [/cloture/, 'closure'], [/punition|sanction/, 'punishments'], [/salaire|paie|periode|absence|versement/, 'payroll'],
    [/remboursement|dette|avance/, 'debts'], [/gerant|depot|confier|comptoir en valeur/, 'manager'],
    [/approvisionnement|inventaire|stock|livraison/, 'stock'], [/produit|catalogue/, 'products'], [/fiche.*journaliere|fiche de|fiche du jour/, 'daily'],
    [/serveuse|equipe|personnel|contrat/, 'team'], [/rapport|performance/, 'reports'], [/parametre|droits|creer un compte|administrateur/, 'settings'],
    [/attente|synchron|reconnect/, 'offline'], [/notification|bonjour/, 'dashboard'], [/compte|connexion/, 'start'],
  ];
  return matches.find(([pattern]) => pattern.test(text))?.[1] || fallback;
}

type Rule = [RegExp, string, string?];
const actionRules: Rule[] = [
  [/nouvelle fiche/, 'Ouvre la saisie d’une fiche pour la date choisie. Sélectionnez une serveuse sans fiche validée, ajoutez ses ventes puis les montants remis et justifiés.', 'daily'],
  [/completer les boissons vendues/, 'Ajoute sur la même fiche les quantités de boissons vendues après une saisie globale. Le total doit égaler le montant déjà enregistré et le complément doit précéder la clôture ou le prochain inventaire concerné.', 'daily'],
  [/montant total/, 'Saisie rapide : indiquez la valeur totale des boissons prises. Vous pourrez ajouter leur détail par produit sur cette fiche avant la clôture ou un inventaire.', 'daily'],
  [/detail par boisson/, 'Saisissez les quantités reçues et vendues pour chaque boisson. Le stock physique par produit est mis à jour lors de la validation.', 'daily'],
  [/valider la fiche/, 'Enregistre la fiche et applique ses effets sur le stock, les encaissements et les dettes. Relisez la date, la serveuse et le manquant avant de confirmer.', 'daily'],
  [/consulter la fiche|voir la fiche/, 'Ouvre le détail de cette fiche : ventes, quantités, argent remis, crédits et manquant. Les éventuelles corrections restent visibles.', 'daily'],
  [/corriger par annulation|confirmer l ecriture inverse|annuler.*(fiche|marchandise|depot)|corriger une/, 'Conserve l’original et ajoute une écriture inverse avec votre motif. Vérifiez les opérations dépendantes, puis saisissez la bonne opération.', undefined],
  [/ajouter une serveuse/, 'Crée le dossier d’une personne : coordonnées, date de prise de service et jour de repos. L’administrateur définit son salaire mensuel.', 'team'],
  [/enregistrer.*sortie|enregistrer une sortie|terminer.*contrat/, 'Termine le contrat à la date affichée, avec un motif. Les fiches, dettes et paiements passés restent conservés.', 'team'],
  [/modifier le salaire|enregistrer le salaire/, 'L’administrateur définit le salaire mensuel du dossier. Les périodes de paie déjà ouvertes conservent leur salaire de référence.', 'team'],
  [/ajouter.*produit.*confier|confier.*casier/, 'Ajoute les produits et quantités confiés au gérant, valorisés au prix de vente. Cette remise transfère une responsabilité et ne constitue pas une vente.', 'manager'],
  [/ajouter.*produit|ajouter le premier/, 'Dans le catalogue, crée une nouvelle référence. Dans une fiche ou une remise, ajoute une ligne à compléter avec le produit et ses quantités.', undefined],
  [/^modifier$/, 'Ouvre la modification de cette référence : nom, famille, conditionnement, tarifs et seuil de stock bas. Les prix des anciennes fiches restent conservés.', 'products'],
  [/approvisionner/, 'Enregistre une livraison fournisseur et augmente le stock. Indiquez le produit, les quantités, le fournisseur, la référence du bon et l’achat total.', 'stock'],
  [/faire un inventaire/, 'Ouvre un comptage du stock physique de tout le bar, réserve et comptoir ensemble. Choisissez Départ pour le premier comptage, puis Périodique pour les suivants.', 'stock'],
  [/valider le stock/, 'Enregistre la livraison ou le comptage affiché. Pour un inventaire, seuls les produits cochés sont concernés ; cochez un produit et saisissez zéro pour enregistrer une quantité nulle.', 'stock'],
  [/inventaire en valeur/, 'Compare la valeur de vente de la marchandise restante chez le gérant à la valeur attendue. L’écart est tracé pour vérification.', 'manager'],
  [/enregistrer un depot/, 'Enregistre l’argent réellement remis au promoteur. Sélectionnez Cash ou Momo et un montant dans le solde disponible. Le dépôt ne crée pas de nouvelle recette.', 'manager'],
  [/enregistrer le comptage/, 'Conserve la valeur réellement comptée et son écart avec la valeur attendue du compte du gérant.', 'manager'],
  [/enregistrer une dette/, 'Crée une avance ou une dette rattachée à une serveuse, avec montant et motif. Les manquants des fiches sont déjà créés automatiquement.', 'debts'],
  [/rembourser|regulariser|confirmer le remboursement|enregistrer le remboursement tardif/, 'Enregistre l’argent effectivement reçu, en Cash ou Momo, et diminue le solde. Après retenue sur une paie validée, une régularisation protège le salaire de la période suivante.', 'debts'],
  [/proposer une punition|enregistrer la proposition/, 'Enregistre un avertissement, une amende ou une mise à pied avec son motif et la période concernée. La proposition n’affecte pas la paie avant validation de l’administrateur.', 'punishments'],
  [/confirmer l annulation/, 'Confirme l’annulation avec le motif saisi et conserve l’historique. Une sanction déjà utilisée sur une paie donne lieu à une régularisation.', undefined],
  [/^valider$/, 'L’administrateur valide cette punition. Une amende entre dans les retenues plafonnées et une mise à pied dans les jours non rémunérés.', 'punishments'],
  [/ouvrir (la|cette) periode|preparer le paiement/, 'Ouvre le dossier du mois pour cette serveuse. Ouvrir cette période fixe ses références ; la validation et les versements sont des étapes distinctes.', 'payroll'],
  [/valider la periode/, 'Après le dernier jour travaillé, fige les calculs et crée le bulletin. Les retenues sont réservées ; enregistrez ensuite les versements réellement effectués.', 'payroll'],
  [/confirmer le versement|confirmer le paiement/, 'Enregistre le montant réellement payé, sa date et son mode. Un versement partiel laisse le reste dû visible. Le paiement est autorisé à partir de la date prévue.', 'payroll'],
  [/creer une fiche corrigee|valider la correction/, 'L’administrateur crée une nouvelle version avec un motif. Le bulletin précédent reste intact ; le nouveau net total ne peut pas être inférieur au total déjà versé.', 'payroll'],
  [/enregistrer le delai/, 'Définit le nombre de jours entre la fin de la période et la date prévue de paiement. Laissez le champ vide pour le délai global. Les périodes ouvertes gardent leur échéance.', 'payroll'],
  [/enregistrer l absence/, 'Enregistre l’intervalle et le motif d’une absence non rémunérée. Le calcul évite de déduire deux fois un jour déjà couvert par une mise à pied.', 'payroll'],
  [/pdf produits|excel produits/, 'Télécharge les quantités, ventes et gains du panneau produits selon sa période, sa famille et son origine de ventes sélectionnées.', 'reports'],
  [/pdf a4|releve pdf/, 'Télécharge la version sélectionnée du bulletin de salaire en PDF. Vérifiez le reste dû et la mention provisoire éventuelle.', 'documents'],
  [/imprimer/, 'Ouvre l’impression du navigateur pour le bulletin affiché. Choisissez une imprimante ou Enregistrer au format PDF.', 'documents'],
  [/whatsapp|partager/, 'Prépare un partage. Choisissez vous-même le destinataire et vérifiez le contenu avant envoi. Selon le téléphone, partagez le fichier PDF ou joignez le téléchargement.', 'documents'],
  [/rapport pdf|^excel$|^exporter$/, 'Télécharge le rapport financier de la date ou de la période affichée. Le panneau produits possède ses propres filtres et boutons d’export.', 'reports'],
  [/cloturer la journee|preparer la cloture|cloture de la journee|journee cloturee/, 'Rapproche les fiches du jour. Vérifiez les montants et un écart non expliqué nul avant de clôturer : la clôture verrouille les saisies ordinaires.', 'closure'],
  [/creer (un|le) (compte|gerant)/, 'L’administrateur crée un accès personnel avec une adresse e-mail, un mot de passe d’au moins 15 caractères et un rôle. Cette action nécessite Internet.', 'settings'],
  [/confirmer les droits/, 'Applique le rôle choisi à cette personne. Administrateur donne accès aux paramètres et à la paie ; Sans accès suspend les opérations après contrôle de son accès.', 'settings'],
  [/enregistrer les parametres/, 'Enregistre le nom du bar, les plafonds, seuils, délais et règles affichés. Relisez les valeurs ; les périodes de salaire déjà ouvertes gardent leurs références.', 'settings'],
  [/enregistrer mon nom/, 'Met à jour votre nom affiché dans l’en-tête et la liste des comptes. Cette action nécessite une connexion Internet.', 'settings'],
  [/modifier mon e.mail/, 'Demande le changement de votre adresse de connexion avec votre mot de passe actuel. Validez ensuite les liens de confirmation reçus.', 'settings'],
  [/modifier mon mot de passe/, 'Change votre mot de passe puis ferme les sessions existantes. Synchronisez les opérations de vos appareils avant de continuer.', 'settings'],
  [/afficher le mot de passe|masquer le mot de passe/, 'Affiche ou masque les caractères du mot de passe que vous saisissez. Vérifiez que personne ne regarde votre écran.', 'settings'],
  [/reessayer cette operation/, 'Renvoie cette opération après correction de la cause du refus, puis reprend les suivantes dans l’ordre. Internet et une session active sont nécessaires. Si le refus persiste, son motif reste visible.', 'offline'],
  [/synchroniser|reessayer|actualiser|verifier mon acces/, 'Recharge les données et tente d’envoyer les opérations en attente. Internet et une session valide sont nécessaires. Un refus laisse un motif à consulter.', 'offline'],
  [/retirer cette operation refusee/, 'Retire uniquement cette opération refusée de la file locale. Lisez le motif et vérifiez les opérations qui en dépendent avant toute ressaisie.', 'offline'],
  [/^verifier$/, 'Ouvre la liste des opérations conservées sur cet appareil qui attendent la confirmation du serveur. Consultez le motif si l’envoi est bloqué.', 'offline'],
  [/se reconnecter|se connecter|deverrouiller hors connexion/, 'Utilise votre e-mail et votre mot de passe. Hors connexion, l’appareil doit avoir été préparé par une première connexion en ligne ; la durée d’accès local est limitée à 30 jours.', 'start'],
  [/ouvrir les donnees locales/, 'Ouvre les données déjà enregistrées sur cet appareil avec votre mot de passe, si un accès local valide existe. La première connexion doit être faite avec Internet.', 'offline'],
  [/se deconnecter|changer de compte/, 'Ferme votre session et verrouille l’accès local. Les opérations en attente restent sur cet appareil ; revenez avec le même compte pour les synchroniser.', 'start'],
  [/mettre a jour/, 'Charge la nouvelle version de l’application. Synchronisez vos opérations si possible et attendez la fin du rechargement.', 'offline'],
  [/rechercher|effacer la recherche/, 'Filtre les éléments par le texte saisi. La recherche globale retrouve les pages, serveuses et produits ; Ctrl + K ou Cmd + K l’ouvre directement.', 'dashboard'],
  [/voir les notifications/, 'Affiche les alertes de stock, dettes et échéances de salaire selon votre rôle. Touchez une alerte pour ouvrir son dossier.', 'dashboard'],
  [/ouvrir le menu|fermer le menu|comptoir, accueil/, 'Ouvre ou ferme la navigation sur téléphone. Chaque entrée mène à un espace de gestion ; le logo revient au tableau de bord.', 'start'],
  [/aide|guide|manuel/, 'Ouvre le manuel complet, avec recherche par sujet, étapes, exemples et points à vérifier. Chaque petite ampoule explique l’élément voisin.', 'start'],
  [/retirer.*produit|retirer la derniere ligne|^retirer$/, 'Enlève cette ligne de la saisie en cours. Vérifiez les totaux recalculés avant d’enregistrer ; une opération déjà validée nécessite une correction motivée.', undefined],
  [/^annuler$/, 'Ferme la saisie sans l’enregistrer. Dans le tableau des punitions, ouvre la demande d’annulation motivée réservée à l’administrateur.', undefined],
  [/^fermer$|fermer la notification|plus tard/, 'Ferme cette fenêtre ou ce message. Les champs non enregistrés devront être ressaisis si vous rouvrez le formulaire.', undefined],
  [/journalier|derniers jours|ce mois|semaine|^mois$|^jour$/, 'Change la période des chiffres de ce panneau. Vérifiez aussi la date de fin ; les filtres du panneau produits sont indépendants du rapport financier.', 'reports'],
  [/fiches validees|tout l historique|en service|anciens contrats|tout le personnel|^en cours$|^soldees$|^toutes$|^tous$|^stock$|^inventaires$|^livraisons$|^mouvements$|^etat du stock$|^etablissement$|^comptes & roles$|^mon compte$|^journal d activite$/, 'Affiche cet onglet ou filtre la liste sans modifier les données. Combinez-le avec la recherche et les autres filtres pour retrouver un dossier.', undefined],
];

export function actionHelp(label: string, section = 'start'): HelpContent {
  const text = normalize(label);
  const chapter = guide.find(item => item.id === section) || guide[0];
  const destination = guide.find(item => normalize(item.title) === text || normalize(item.title).startsWith(text) && text.length > 5);
  const rule = actionRules.find(([pattern]) => pattern.test(text));
  return { title: label || 'Cette action', body: rule?.[1] || (destination ? `Ouvre cet espace. ${destination.summary}` : `Ouvre ou sélectionne « ${label} ». ${chapter.summary} Vérifiez les informations du dossier avant toute validation.`), section: rule?.[2] || destination?.id || section };
}

const errorRules: [RegExp, string, string][] = [
  [/stock insuffisant/, 'La quantité demandée est supérieure au stock disponible indiqué dans le message. Réduisez la quantité vendue, vérifiez le produit ou enregistrez un approvisionnement avant de réessayer.', 'stock'],
  [/detail totalise|détail totalise|total.*fiche indique|montant.*fiche indique/, 'Les quantités choisies ne donnent pas le montant global enregistré sur la fiche. Ajustez les quantités, le nombre de casiers vendus ou vérifiez le prix du produit ; la somme doit être identique.', 'daily'],
  [/quantites saisies representent|quantités saisies représentent|rapport doit inclure toutes les boissons|total vendu pour .* inferieur/, 'Les quantités du rapport ne correspondent pas aux fiches détaillées ou au montant total de la journée. Vérifiez les quantités déjà saisies par serveuse, puis ajoutez les boissons des fiches globales jusqu’à retrouver le montant total des fiches.', 'daily'],
  [/verifiez les bouteilles et les casiers|vérifiez les bouteilles et les casiers/, 'Le nombre de casiers dépasse le nombre de bouteilles saisi, ou ce produit ne se vend pas en casier. Corrigez les deux quantités affichées.', 'daily'],
  [/inventaire.*deja compte|inventaire.*déjà compté|comptage.*deja|comptage.*déjà/, 'Un comptage physique a déjà fixé le stock de ce produit après la fiche. Le diminuer maintenant compterait la vente deux fois. Vérifiez le mouvement d’inventaire ou demandez à l’administrateur une régularisation du stock.', 'stock'],
  [/journee.*cloturee|journée.*clôturée/, 'La clôture verrouille les opérations de cette journée. Le détail des boissons et les fiches doivent être vérifiés avant la clôture. Contactez l’administrateur pour connaître la procédure de régularisation.', 'closure'],
  [/depasse.*marchandise|dépasse.*marchandise|confiez d abord|confiez d’abord/, 'Le compte du gérant sélectionné ne dispose pas d’assez de marchandise pour cette fiche. Vérifiez le gérant et le solde, puis enregistrez une remise avant de réessayer.', 'manager'],
  [/total declare depasse|total déclaré dépasse|ecart.*superieur|écart.*supérieur/, 'Les montants saisis dépassent la valeur des boissons vendues. Vérifiez le cash, le Mobile Money, les dépenses et le crédit client.', 'daily'],
  [/plafond de dette|plafond des avances/, 'Le montant ferait dépasser le plafond autorisé pour cette serveuse. Vérifiez son solde dans « Dettes & manquants » ou contactez l’administrateur.', 'debts'],
  [/credit.*desactive|crédit.*désactivé|ventes a credit/, 'Les ventes à crédit sont désactivées dans les paramètres. Retirez le crédit de cette fiche ou demandez à l’administrateur de vérifier le réglage.', 'daily'],
  [/fiche existe deja|fiche.*déjà.*serveuse|a deja une fiche|a déjà une fiche/, 'Une fiche validée existe déjà pour cette serveuse à cette date. Consultez « Fiche du jour » et ouvrez la fiche existante.', 'daily'],
  [/serveuse.*non active|serveuse.*introuvable/, 'Cette serveuse n’est pas éligible à la date choisie. Vérifiez la date et le dossier de la serveuse.', 'team'],
  [/date invalide|date ne peut pas etre dans le futur|date ne peut pas être dans le futur/, 'La date doit être valide et ne peut pas être postérieure à aujourd’hui. Corrigez la date de la fiche.', 'daily'],
  [/compte gerant|compte gérant|selectionnez le gerant|sélectionnez le gérant/, 'Aucun compte gérant valide n’est associé à la fiche. Sélectionnez un compte gérant actif ou demandez à l’administrateur de le créer.', 'manager'],
  [/session.*expiree|session.*expirée|reconnectez-vous/, 'La session de connexion a expiré. Reconnectez-vous, puis renvoyez l’opération depuis « Vérifier » si elle est en attente.', 'start'],
  [/connexion internet|connectez-vous a internet|connectez-vous à internet/, 'Cette opération nécessite une connexion Internet. Rétablissez la connexion puis réessayez.', 'offline'],
  [/role ne permet pas|action reservee|action réservée/, 'Votre rôle ne permet pas cette action. Demandez à l’administrateur de vérifier vos droits.', 'settings'],
  [/detail.*deja enregistre|détail.*déjà enregistré/, 'Les boissons de cette fiche ont déjà été détaillées. Ouvrez la fiche pour consulter les quantités enregistrées.', 'daily'],
];

export function errorHelp(message: string): HelpContent {
  const text = normalize(message);
  const match = errorRules.find(([pattern]) => pattern.test(text));
  return {
    title: 'Cause du message et correction',
    body: `${match?.[1] || 'Cause signalée par la validation : ' + message + ' Vérifiez les données citées. Si le message indique une panne technique ou de configuration, réessayez avec une connexion stable ou contactez l’administrateur.'}${match ? ` Message exact : ${message}` : ''}`,
    section: match?.[2] || 'daily',
  };
}

const fieldRules: Rule[] = [
  [/parrain|personne de reference/, 'Nom et coordonnées utiles de la personne de référence de la serveuse. Cette information permet de la retrouver ou de la contacter si nécessaire.', 'team'],
  [/bouteilles par casier|conditionnement/, 'Nombre de bouteilles contenues dans un casier complet de cette référence, de 1 à 1 000. Exemple : avec un conditionnement de 24, 10 casiers et 2 bouteilles représentent 242 bouteilles.', 'products'],
  [/seuil.*stock|seuil d alerte.*bouteille/, 'Quantité à partir de laquelle le produit apparaît en stock bas : l’alerte se déclenche lorsque le stock est inférieur ou égal à ce seuil. Indiquez des bouteilles ou des unités selon le produit.', 'stock'],
  [/dont casiers/, 'Nombre de casiers entiers vendus au tarif casier. Les bouteilles restantes utilisent le tarif unitaire ; ce nombre ne peut pas dépasser la quantité vendue.', 'daily'],
  [/casiers|cartons/, 'Nombre de casiers entiers. Le total est casiers × bouteilles par casier + bouteilles seules. Exemple : 10 casiers de 24 et 2 bouteilles font 242 bouteilles.', 'stock'],
  [/bouteilles|unites|quantite/, 'Saisissez une quantité entière dans l’unité indiquée. Pour Sobebra, le champ bouteilles complète les casiers ; le total est affiché sous les champs.', 'stock'],
  [/origine des ventes/, 'Choisissez les fiches déclarées ou les ventes déduites des comptages physiques. Les deux sources couvrent des méthodes différentes et ne sont jamais additionnées.', 'reports'],
  [/famille/, 'Sobebra regroupe les boissons gérées en casiers et bouteilles. Autres produits utilise les unités. Un filtre change seulement les références affichées.', 'products'],
  [/nature du comptage/, 'Départ fixe le premier comptage de chaque produit. Périodique compare le comptage actuel au précédent avec les entrées et les ventes de l’intervalle.', 'stock'],
  [/achat totale/, 'Montant réellement payé au fournisseur pour cette livraison, en FCFA entiers. Il est conservé avec la réception sans remplacer automatiquement le coût de référence du produit.', 'stock'],
  [/prix.*casier/, 'Tarif de vente d’un casier entier. Il est proposé à prix unitaire × conditionnement et peut être ajusté séparément.', 'products'],
  [/prix.*achat|cout/, 'Coût d’une seule bouteille ou unité, en FCFA entiers. Il sert à valoriser le stock et à calculer le gain des nouvelles ventes.', 'products'],
  [/prix.*vente/, 'Prix d’une seule bouteille ou unité vendue, en FCFA entiers. Les fiches déjà validées conservent leur ancien tarif.', 'products'],
  [/recu/, 'Quantité confiée à la serveuse pour ce produit. Le vendu ne peut pas dépasser le reçu ; reçu moins vendu donne le reste.', 'daily'],
  [/vendu/, 'Quantité effectivement vendue pour ce produit. Les invendus restent disponibles en stock. Vérifiez aussi les casiers vendus au tarif casier.', 'daily'],
  [/cash remis|especes/, 'Argent liquide effectivement remis pour cette fiche. Ne rajoutez pas les dépôts au promoteur : ils sont suivis séparément.', 'daily'],
  [/mobile money remis|momo/, 'Montant effectivement reçu par Mobile Money pour cette fiche, en FCFA entiers. Vérifiez les références des transactions.', 'daily'],
  [/justification.*depense/, 'Précisez l’objet de la dépense. Cette justification est obligatoire dès qu’un montant de dépense est déclaré.', 'daily'],
  [/depenses/, 'Dépenses réelles et justifiées liées à cette fiche. Elles expliquent une partie des ventes non remise en cash ou Momo.', 'daily'],
  [/credit client|client et contact|nom et contact/, 'Indiquez le crédit accordé et les coordonnées permettant son suivi. Les crédits de la fiche sont enregistrés comme dettes de la serveuse.', 'daily'],
  [/serveuse|personne concernee/, 'Choisissez la personne à laquelle cette opération appartient. Pour une fiche, seules les personnes éligibles sans fiche déjà validée à cette date sont proposées.', 'team'],
  [/compte.*gerant|compte a consulter/, 'Sélectionnez le gérant auquel rattacher les opérations. Un gérant consulte son propre compte ; l’administrateur peut choisir un compte ou une vente directe.', 'manager'],
  [/salaire mensuel|nouveau salaire/, 'Salaire mensuel de référence en FCFA entiers, modifiable par l’administrateur. Une période déjà ouverte conserve sa référence.', 'payroll'],
  [/delai.*paiement/, 'Nombre de jours après la fin de la période pour prévoir le paiement, de 0 à 90. Vide dans le réglage individuel signifie délai global ; les périodes ouvertes ne changent pas.', 'payroll'],
  [/retenue maximale/, 'Pourcentage maximal du salaire de période utilisable pour les dettes, manquants, amendes et avances. Le solde non retenu reste ouvert.', 'settings'],
  [/prime/, 'Prime ajoutée au net de cette période avant validation. Saisissez zéro en l’absence de prime.', 'payroll'],
  [/net corrige/, 'Nouveau net TOTAL de la période, et non différence à ajouter. Il doit être au moins égal au total déjà versé ; un motif détaillé est requis.', 'payroll'],
  [/montant verse|montant rembourse|remboursement apres retenue/, 'Montant réellement payé ou reçu, en FCFA entiers. Respectez le reste dû affiché. Un montant partiel conserve un solde restant.', undefined],
  [/mode.*paiement|mode.*reglement|mode.*depot|mode.*remboursement/, 'Choisissez le moyen réellement utilisé : Cash pour les espèces ou Mobile Money pour un transfert. Cette sélection détermine le solde concerné.', undefined],
  [/date de paiement reelle/, 'Date à laquelle le versement a réellement eu lieu. Elle doit être comprise entre l’échéance prévue et aujourd’hui.', 'payroll'],
  [/version de fiche/, 'Choisissez le bulletin créé lors d’une validation, d’un versement ou d’une correction. Une ancienne version conserve les montants et le reste dû de son époque.', 'documents'],
  [/nom du bar|localisation/, 'Information de l’établissement affichée sur les fiches et les rapports. Les bulletins déjà validés conservent les informations de leur création.', 'settings'],
  [/mois des salaires|periode de paie/, 'Mois travaillé auquel rattacher la paie ou la sanction. La date prévue de paiement peut être dans le mois suivant.', 'payroll'],
  [/absence|premier jour|dernier jour/, 'Indiquez les dates réelles de l’intervalle non rémunéré, début et fin inclus. La fin doit être égale ou postérieure au début.', 'payroll'],
  [/mot de passe/, 'Utilisez votre mot de passe personnel en respectant les majuscules. Pour un nouveau mot de passe, saisissez au moins 15 caractères et confirmez la même valeur.', 'start'],
  [/e.mail/, 'Adresse exacte servant à la connexion. Pour modifier l’adresse administrateur, le mot de passe actuel et les confirmations reçues par e-mail sont nécessaires.', 'settings'],
  [/role/, 'Gérant donne accès à la gestion quotidienne. Administrateur donne aussi accès aux paramètres, comptes et paiements. Sans accès suspend le compte.', 'settings'],
  [/seuil|plafond/, 'Limite ou seuil utilisé dans les alertes et validations. Vérifiez l’unité affichée : FCFA pour un montant, % pour une retenue.', 'settings'],
  [/regrouper/, 'Change le regroupement des points du graphique par jour, semaine ou mois. Les bornes de la période restent sélectionnées.', 'reports'],
  [/recherch|nom ou motif|cherch|que recherchez/, 'Tapez un nom ou un mot du motif pour réduire la liste. Effacez la recherche pour retrouver tous les éléments autorisés.', undefined],
  [/date|mois/, 'Choisissez la date ou le mois concerné avant la saisie ou l’analyse. Les opérations ne peuvent pas être enregistrées à une date future.', undefined],
  [/motif|observation|reference|justification/, 'Décrivez précisément l’opération et conservez une référence utile. Un motif de correction explique l’erreur tout en gardant l’original dans l’historique.', undefined],
  [/fournisseur/, 'Nom du fournisseur de cette livraison. Ajoutez la référence du bon pour retrouver la preuve de réception.', 'stock'],
  [/produit/, 'Choisissez une référence du catalogue. Les prix et le conditionnement de cette référence sont utilisés pour la nouvelle saisie.', 'products'],
  [/jour de repos/, 'Jour de repos habituel de cette personne, utilisé comme information de planning. Une absence non rémunérée se saisit séparément dans le dossier de paie.', 'team'],
  [/telephone|parrain|nom et prenoms|nom de l utilisateur|nom affiche/, 'Coordonnée ou identité du dossier concerné. Renseignez une information claire pour retrouver la personne et ses documents.', 'team'],
  [/statut|filtrer|categorie|nature|^type$/, 'Sélectionnez la nature de l’opération ou le filtre souhaité. Un filtre change la liste affichée ; dans un formulaire, ce choix détermine les champs nécessaires.', undefined],
];

export function fieldHelp(label: string, section = 'start', hint?: string): HelpContent {
  const rule = fieldRules.find(([pattern]) => pattern.test(normalize(label)));
  return { title: label, body: [rule?.[1] || 'Renseignez la valeur demandée pour le dossier affiché. Vérifiez l’unité, les limites et les informations avant d’enregistrer.', hint].filter(Boolean).join(' '), section: rule?.[2] || section };
}

export function statHelp(label: string, section: string): HelpContent {
  const text = normalize(label);
  let body = 'Total calculé à partir des opérations enregistrées. Les opérations en attente de synchronisation restent provisoires.';
  if (/gain|marge/.test(text)) body = 'Ventes enregistrées moins le coût conservé des quantités vendues. Ce montant ne déduit pas toutes les charges de l’établissement.';
  else if (/manquant/.test(text)) body = 'Montants non remis ou non justifiés sur les fiches. Pour une fiche détaillée : ventes moins cash, Momo, dépenses et crédits.';
  else if (/dette|regulariser|avance/.test(text)) body = 'Solde encore ouvert, après les remboursements et les retenues effectivement soldées. Il reflète la situation actuelle, toutes dates confondues.';
  else if (/stock.*achat|valeur.*achat/.test(text)) body = 'Quantités actuellement disponibles multipliées par le coût unitaire de référence des produits.';
  else if (/stock|marchandise/.test(text)) body = section === 'manager' ? 'Valeur de vente de la marchandise encore sous la responsabilité du gérant. Une remise est distincte d’une vente.' : 'Quantité ou valeur actuellement disponible dans tout le bar, réserve et comptoir compris. Les ventes et inventaires mettent ce stock à jour.';
  else if (/cash|momo|remis|encaisse/.test(text)) body = section === 'manager' ? 'Argent réellement détenu par le gérant dans ce mode, après les dépôts au promoteur. Un dépôt n’est pas une nouvelle vente.' : 'Montants effectivement remis sur les fiches validées de la période. Les dépôts et remboursements sont suivis séparément.';
  else if (/vente/.test(text)) body = 'Chiffre d’affaires des fiches validées de la date ou de la période affichée, aux tarifs conservés lors des ventes. Les fiches annulées sont exclues.';
  else if (/depense/.test(text)) body = 'Total des dépenses justifiées conservées sur les fiches validées de la période sélectionnée.';
  return { title: label, body, section };
}
