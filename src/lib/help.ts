import guide from '../content/user-guide.json';

export const guideSections = guide;
export type GuideSectionId = typeof guide[number]['id'];
export interface HelpContent { title: string; body: string; section: string; example?: string; details?: { label: string; value: string }[] }
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, ' ').replace(/\s+/g, ' ').trim();

export function sectionForTitle(title: string, fallback = 'start'): string {
  const text = normalize(title);
  const matches: [RegExp, string][] = [
    [/point d une serveuse/, 'daily'],
    [/cloture|point de la journee/, 'closure'], [/punition|sanction/, 'punishments'], [/salaire|paie|periode|absence|versement/, 'payroll'],
    [/remboursement|dette|avance/, 'debts'], [/gerant|depot|confier|comptoir en valeur/, 'manager'],
    [/approvisionnement|inventaire|stock|livraison/, 'stock'], [/produit|catalogue/, 'products'], [/fiche.*journaliere|fiche de|fiche du jour/, 'daily'],
    [/serveuse|equipe|personnel|contrat/, 'team'], [/rapport|performance/, 'reports'], [/parametre|droits|creer un compte|administrateur/, 'settings'],
    [/attente|synchron|reconnect/, 'offline'], [/notification|bonjour/, 'dashboard'], [/compte|connexion/, 'start'],
  ];
  return matches.find(([pattern]) => pattern.test(text))?.[1] || fallback;
}

type Rule = [RegExp, string, string?];
const actionRules: Rule[] = [
  [/corrections.*5 h|modifier cette operation|supprimer cette operation/, 'Ouvre le journal des opérations modifiables ou supprimables pendant les 5 heures suivant leur enregistrement initial. Le motif et les anciennes valeurs restent conservés. Une modification ne repousse pas l’échéance et les soldes liés sont recalculés.', 'closure'],
  [/enregistrer le point d une serveuse|enregistrer et passer a la suivante/, 'Enregistre la situation de la serveuse. Si elle a travaillé, saisissez son cash, son Momo, son manquant et les dettes clients avec nom et numéro. Le manquant entre dans sa paie ; les dettes clients restent à la charge des clients. Passe ensuite à la suivante.', 'daily'],
  [/fiche journaliere pdf/, 'Télécharge une fiche imprimable avec les noms de toutes les serveuses, leurs situations, leurs montants, les totaux et la répartition Sobebra / Autres produits.', 'documents'],
  [/nouvelle fiche|enregistrer une prise|enregistrer les produits pris/, 'Enregistre la serveuse et la valeur des produits pris à la date choisie. Le gérant est la personne connectée. Plusieurs prises sont possibles ; l’argent rapporté, les dépenses, les crédits et les dettes seront renseignés au point de la journée.', 'daily'],
  [/point de la journee/, 'Vérifie que toutes les serveuses sont renseignées. Indiquez la valeur des autres produits vendus ; Sobebra est calculé par différence. La validation diminue les deux comptes de marchandises sans modifier les encaissements.', 'closure'],
  [/enregistrer le rapport produits/, 'Complète une seule fois les quantités vendues d’une journée dont le point financier est déjà enregistré. Le total produits doit égaler les montants des fiches. Les encaissements restent conservés.', 'closure'],
  [/completer les boissons vendues/, 'Ajoute sur la même fiche les quantités de boissons vendues après une saisie globale. Le total doit égaler le montant déjà enregistré et le complément doit précéder la clôture ou le prochain inventaire concerné.', 'daily'],
  [/montant total|sobebra pris|autres produits pris/, 'Indiquez séparément la valeur des produits Sobebra et des autres produits pris. Le total est calculé automatiquement et ne peut pas dépasser le solde de la famille correspondante.', 'daily'],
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
  [/creer (un|le) (compte|gerant)/, 'Pour un gérant, l’administrateur définit seulement un nom d’utilisateur et un mot de passe temporaire d’au moins 15 caractères. Le gérant remplace ce mot de passe à sa première connexion. Un compte administrateur utilise un nom et une adresse e-mail. Cette action nécessite Internet.', 'settings'],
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
  [/se reconnecter|se connecter|deverrouiller hors connexion/, 'Utilise votre nom d’utilisateur (ou votre adresse e-mail pour un administrateur) et votre mot de passe. Hors connexion, l’appareil doit avoir été préparé par une première connexion en ligne ; la durée d’accès local est limitée à 30 jours.', 'start'],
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
  [/journalier|hebdomadaire|mensuel|derniers jours|ce mois|semaine|^mois$|^jour$/, 'Change la période des chiffres de ce panneau. Les rapports utilisent le jour, la semaine du lundi au dimanche ou le mois de la date choisie, jusqu’à aujourd’hui pour une période en cours.', 'reports'],
  [/fiches validees|tout l historique|en service|anciens contrats|tout le personnel|^en cours$|^soldees$|^toutes$|^tous$|^stock$|^inventaires$|^livraisons$|^mouvements$|^etat du stock$|^etablissement$|^comptes & roles$|^mon compte$|^journal d activite$/, 'Affiche cet onglet ou filtre la liste sans modifier les données. Combinez-le avec la recherche et les autres filtres pour retrouver un dossier.', undefined],
];

export function actionHelp(label: string, section = 'start'): HelpContent {
  const text = normalize(label);
  const chapter = guide.find(item => item.id === section) || guide[0];
  const destination = guide.find(item => normalize(item.title) === text || normalize(item.title).startsWith(text) && text.length > 5);
  const rule = actionRules.find(([pattern]) => pattern.test(text));
  return { title: label || 'Cette action', body: rule?.[1] || (destination ? `Ouvre cet espace. ${destination.summary}` : `Ouvre ou sélectionne « ${label} ». ${chapter.summary} Vérifiez les informations du dossier avant toute validation.`), section: rule?.[2] || destination?.id || section };
}

const errorRules: [RegExp, string, string, string?][] = [
  [/delai de 5 heures|5 heures.*depasse/, 'Les 5 heures depuis l’enregistrement initial sont écoulées. L’opération ne peut plus être modifiée ni supprimée, même par l’administrateur. Consultez son historique dans « Corrections · 5 h ». Une modification ne repousse jamais l’échéance.', 'closure'],
  [/correction impossible.*operation liee/, 'La correction rendrait une opération liée incohérente. Vérifiez les points, dépôts, remboursements, inventaires ou paiements intervenus ensuite. Corrigez d’abord la saisie liée erronée pendant son propre délai, puis réessayez. Si le contrôle échoue, aucune donnée n’est modifiée.', 'closure'],
  [/total.*depasse.*marchandise|montant depasse la valeur de marchandise|marchandise confiee insuffisante/, 'Vérifiez le compte sélectionné et les montants déclarés. Dans « Compte du gérant », l’administrateur doit enregistrer uniquement les marchandises réellement confiées et vérifier le solde disponible. Remettre des saisies à zéro ne réapprovisionne pas ce compte.', 'manager', 'Compte du gérant : solde de marchandise et historique des remises.'],
  [/repart.*solde|solde.*repart|stock non reparti/, 'Le stock existe dans le total mais n’est pas entièrement classé par famille. L’administrateur doit utiliser « Répartir le solde non classé » dans le compte concerné et renseigner Sobebra et Autres produits selon le stock réel. Cette répartition n’augmente pas le stock ; une remise à zéro des saisies ne la remplace pas.', 'manager', 'Compte du gérant : Répartir le solde non classé.'],
  [/marchandise disponible dans.*famille/, 'La famille concernée ne dispose pas d’assez de marchandise. Vérifiez le montant des autres produits, puis les soldes Sobebra et Autres produits dans le compte du gérant. L’administrateur doit vérifier les remises réelles de cette famille.', 'manager'],
  [/terminez.*prises.*attente|validez le point.*avant le depot/, 'Terminez le point des prises de la journée concernée avant de reprendre cette action. Les encaissements et la répartition par famille doivent être validés dans le bon ordre.', 'closure'],
  [/renseignez le point de chaque|situation.*renseigner|presence.*incomplet/, 'Renseignez la situation de toutes les serveuses de la journée : travail, repos ou absence. Pour chaque serveuse qui a travaillé, enregistrez son point individuel avant de valider la journée.', 'daily'],
  [/autres produits.*depasse.*total/, 'Corrigez la valeur des autres produits vendus : elle doit être comprise entre zéro et le total de la journée. Sobebra est calculé par différence.', 'closure'],
  [/limite de 20|maximum 20/, 'Une fiche est limitée à 20 dettes clients. Complétez les lignes déjà présentes ou retirez une ligne inutile avant d’en ajouter une autre.', 'daily'],
  [/mise a jour.*point de la journee/, 'La base ne dispose pas encore de la nouvelle saisie des prises et du point. Exécutez le fichier SQL complet fourni pour cette version, puis reconnectez-vous.', 'closure', 'Supabase SQL Editor : supabase/livraison_complete.sql.'],
  [/point de cette.*deja enregistre|rapport produits.*deja enregistre/, 'Ces montants ont déjà été validés. Consultez le point existant et ses prises ; une correction financière nécessite une régularisation par l’administrateur.', 'closure', 'Point de la journée de la date concernée.'],
  [/total rapporte et justifie depasse|total declare depasse|total remis et justifie depasse/, 'Le cash, le Mobile Money, les dépenses et les crédits dépassent le total de toutes les prises de cette serveuse. Corrigez les montants rapportés ou justifiés dans le point de la journée.', 'closure', 'Cash, Mobile Money, dépenses et crédits de la serveuse.'],
  [/nom de produit de 2 a 150/, 'Le nom du produit doit contenir entre 2 et 150 caractères. Raccourcissez ou complétez ce nom avant d’enregistrer.', 'products', 'Champ « Nom du produit » du catalogue.'],
  [/nom de 2 a 150/, 'Le nom de la serveuse doit contenir entre 2 et 150 caractères. Raccourcissez ou complétez ce nom avant d’enregistrer.', 'team', 'Champ « Nom et prénoms » du personnel.'],
  [/quantite du tarif|prix ou quantite du tarif/, 'La quantité couverte par le prix doit être un nombre entier de 1 à 1 000 et le prix doit être un montant entier positif. Corrigez le tarif du produit.', 'products', 'Champs « Prix pour », « Quantité du tarif » et « Prix de vente » du produit.'],
  [/prix par lot/, 'La base doit être mise à jour pour enregistrer les prix par lot. Demandez à l’administrateur d’installer la mise à jour SQL « prix par lot », puis actualisez l’application.', 'products', 'Mise à jour du catalogue par l’administrateur.'],
  [/ce produit existe deja/, 'Un produit porte déjà ce nom dans le catalogue. Retrouvez cette référence pour la modifier ou choisissez un nom distinct.', 'products', 'Champ « Nom du produit » du catalogue.'],
  [/total declare depasse|total remis et justifie depasse/, 'Le cash, le Mobile Money, les dépenses et les crédits additionnés dépassent le montant de la fiche. Corrigez ces montants en les comparant à la marchandise prise ou aux ventes indiquées.', 'daily', 'Champs Cash remis, Mobile Money remis, Dépenses justifiées et Crédit client de la fiche.'],
  [/depot depasse|depot ne peut pas depasser/, 'Le montant du dépôt dépasse les fonds disponibles. Vérifiez le montant et le mode Cash ou Mobile Money sélectionné.', 'manager', 'Montant et mode du dépôt dans « Compte du gérant ».'],
  [/quantites incoherentes ou stock insuffisant/, 'Ce refus peut concerner plusieurs contrôles : reçu supérieur à zéro, vendu inférieur ou égal au reçu, reçu disponible en stock et casiers compatibles avec le produit. Vérifiez la ligne du produit nommé dans le message.', 'daily', 'Quantités reçues, vendues et casiers du produit cité ; stock disponible dans « Stock & inventaire ».'],
  [/quantite nulle ou stock insuffisant/, 'La quantité doit être supérieure à zéro et ne pas dépasser le stock disponible. Vérifiez chaque produit de la remise.', 'manager', 'Quantités de la remise au gérant et stock du produit cité.'],
  [/stock insuffisant pour inverser/, 'L’annulation retirerait plus de stock qu’il n’en reste actuellement. Consultez les ventes et les mouvements intervenus après cette opération avant toute régularisation.', 'stock', 'Historique des livraisons, inventaires et mouvements du produit.'],
  [/stock initial deja compte/, 'Un inventaire de départ existe déjà pour ce produit. Choisissez un inventaire périodique pour le nouveau comptage.', 'stock', 'Champ « Nature du comptage ».'],
  [/comptage depasse le stock initial/, 'Le stock compté est supérieur au stock de départ augmenté des approvisionnements enregistrés. Vérifiez le comptage et les livraisons manquantes.', 'stock', 'Quantités comptées et livraisons depuis le précédent inventaire.'],
  [/periode deja cloturee|cloturez d abord la periode|respectez la date de paiement|versement depasse le reste du|net inferieur aux versements/, 'Vérifiez le statut de la période, sa date de paiement prévue, le reste dû et les versements déjà enregistrés. Une période validée conserve ses montants ; le net corrigé ne peut pas être inférieur au total déjà versé.', 'payroll', 'Dossier « Salaires » de la serveuse : période, date et montant du versement ou de la correction.'],
  [/identifiant ou mot de passe local incorrect/, 'Le nom d’utilisateur (ou l’adresse e-mail) ou le mot de passe ne correspond pas à l’accès local préparé sur cet appareil. Utilisez les identifiants de la dernière connexion en ligne réussie.', 'start', 'Champs « Nom d’utilisateur ou adresse e-mail » et « Mot de passe » de la connexion hors ligne.'],
  [/connexion impossible/, 'La connexion n’a pas abouti. Ce message ne distingue pas un refus des identifiants d’une indisponibilité du réseau. Vérifiez le nom d’utilisateur (ou l’adresse e-mail), le mot de passe et Internet ; les données locales restent accessibles si cet appareil a déjà été préparé.', 'start', 'Écran de connexion : nom d’utilisateur ou adresse e-mail, mot de passe et connexion Internet.'],
  [/operation.*refusee.*operations en attente/, 'Une opération précédente a été refusée et bloque les suivantes. Ouvrez « Vérifier » et consultez l’ampoule placée à côté de son motif avant de réessayer.', 'offline', 'Liste « Opérations en attente », première opération refusée.'],
  [/telechargement a echoue|export a echoue|document n a pas pu/, 'Le fichier n’a pas pu être créé, téléchargé ou partagé. Réessayez le téléchargement et vérifiez que le navigateur autorise les fichiers ; utilisez le téléchargement si le partage du téléphone est indisponible.', 'documents', 'Bouton PDF, Excel ou partage du rapport concerné.'],
  [/stock insuffisant/, 'La quantité demandée est supérieure au stock disponible indiqué dans le message. Réduisez la quantité vendue, vérifiez le produit ou enregistrez un approvisionnement avant de réessayer.', 'stock'],
  [/detail totalise|détail totalise|total.*fiche indique|montant.*fiche indique/, 'Les quantités choisies ne donnent pas le montant global enregistré sur la fiche. Ajustez les quantités, le nombre de casiers vendus ou vérifiez le prix du produit ; la somme doit être identique.', 'daily'],
  [/quantites saisies representent|quantités saisies représentent|rapport doit inclure toutes les boissons|total vendu pour .* inferieur/, 'Les quantités du rapport ne correspondent pas aux fiches détaillées ou au montant total de la journée. Vérifiez les quantités déjà saisies par serveuse, puis ajoutez les boissons des fiches globales jusqu’à retrouver le montant total des fiches.', 'daily'],
  [/verifiez les bouteilles et les casiers|vérifiez les bouteilles et les casiers/, 'Le nombre de casiers dépasse le nombre de bouteilles saisi, ou ce produit ne se vend pas en casier. Corrigez les deux quantités affichées.', 'daily'],
  [/inventaire.*deja compte|inventaire.*déjà compté|comptage.*deja|comptage.*déjà/, 'Un comptage physique a déjà fixé le stock de ce produit après la fiche. Le diminuer maintenant compterait la vente deux fois. Vérifiez le mouvement d’inventaire ou demandez à l’administrateur une régularisation du stock.', 'stock'],
  [/journee.*cloturee|journée.*clôturée/, 'La clôture verrouille les opérations de cette journée. Le détail des boissons et les fiches doivent être vérifiés avant la clôture. Contactez l’administrateur pour connaître la procédure de régularisation.', 'closure'],
  [/montant depasse la valeur de marchandise|confiez d abord/, 'Le compte du gérant sélectionné ne dispose pas d’assez de marchandise pour cette fiche. Vérifiez le gérant et le solde, puis enregistrez une remise avant de réessayer.', 'manager'],
  [/total declare depasse|total déclaré dépasse|ecart.*superieur|écart.*supérieur/, 'Les montants saisis dépassent la valeur des boissons vendues. Vérifiez le cash, le Mobile Money, les dépenses et le crédit client.', 'daily'],
  [/plafond de dette|plafond des avances/, 'Le montant ferait dépasser le plafond autorisé pour cette serveuse. Vérifiez son solde dans « Dettes & manquants » ou contactez l’administrateur.', 'debts'],
  [/credit.*desactive|crédit.*désactivé|ventes a credit/, 'Les ventes à crédit sont désactivées dans les paramètres. Retirez le crédit de cette fiche ou demandez à l’administrateur de vérifier le réglage.', 'daily'],
  [/fiche existe deja|fiche.*déjà.*serveuse|a deja une fiche|a déjà une fiche/, 'Une fiche validée existe déjà pour cette serveuse à cette date. Consultez « Fiche du jour » et ouvrez la fiche existante.', 'daily'],
  [/serveuse.*non active|serveuse.*introuvable|serveuse.*pas en service/, 'Cette serveuse n’est pas disponible ou n’est pas en service à la date choisie. Vérifiez la date et son dossier.', 'team'],
  [/date invalide|date ne peut pas etre dans le futur|date ne peut pas être dans le futur/, 'La date doit être valide et ne peut pas être postérieure à aujourd’hui. Corrigez la date de la fiche.', 'daily'],
  [/gerant connecte|compte connecte.*gerer cette fiche/, 'La fiche doit être rattachée à la personne connectée. Vérifiez votre connexion et demandez à l’administrateur d’installer la mise à jour SQL « gérant connecté » si elle est signalée.', 'start', 'Nom de la personne connectée affiché sur la fiche et mise à jour de la base.'],
  [/compte gerant|compte gérant|selectionnez le gerant|sélectionnez le gérant/, 'Le compte rattaché à cette opération n’est pas disponible. Vérifiez le nom de la personne connectée et demandez à l’administrateur de contrôler son accès.', 'manager'],
  [/session.*expiree|session.*expirée|reconnectez-vous/, 'La session de connexion a expiré. Reconnectez-vous, puis renvoyez l’opération depuis « Vérifier » si elle est en attente.', 'start'],
  [/connexion internet|connectez-vous a internet|connectez-vous à internet/, 'Cette opération nécessite une connexion Internet. Rétablissez la connexion puis réessayez.', 'offline'],
  [/role ne permet pas|action reservee|action réservée/, 'Votre rôle ne permet pas cette action. Demandez à l’administrateur de vérifier vos droits.', 'settings'],
  [/detail.*deja enregistre|détail.*déjà enregistré/, 'Les boissons de cette fiche ont déjà été détaillées. Ouvrez la fiche pour consulter les quantités enregistrées.', 'daily'],
];

export function errorHelp(message: string, fallback = 'start'): HelpContent {
  const text = normalize(message);
  const match = errorRules.find(([pattern]) => pattern.test(text));
  return {
    title: 'Cause du message et correction',
    body: match?.[1] || 'Le message ci-dessous est le motif disponible. Il ne permet pas de déterminer une cause plus précise. Vérifiez les informations citées et transmettez ce message à l’administrateur si le problème persiste.',
    section: match?.[2] || fallback,
    details: [
      { label: 'Où vérifier', value: match?.[3] || guide.find(chapter => chapter.id === (match?.[2] || fallback))?.title || 'Opération et champs indiqués dans le message.' },
      { label: 'Message exact', value: message },
    ],
  };
}

const fieldRules: Rule[] = [
  [/periode des quantites/, 'Choisissez Jour, Semaine, Mois ou Personnalisée pour les nombres vendus. La semaine va du lundi au dimanche ; le mois suit le calendrier. Personnalisée permet de choisir un début et une fin inclus. Le nombre restant correspond toujours au stock actuel.', 'dashboard'],
  [/date des quantites/, 'Choisissez le jour de référence des ventes affichées. Pour Semaine ou Mois, toute la semaine ou le mois de cette date est pris en compte, jusqu’à aujourd’hui pour une période en cours. Le stock restant reste actuel.', 'dashboard'],
  [/^date de debut$|^date de fin$/, 'Définissez le début et la fin de la période personnalisée des quantités vendues. Les deux dates sont incluses ; la fin doit être égale ou postérieure au début et ne peut pas être future. Le stock restant correspond à la situation actuelle.', 'dashboard'],
  [/autres produits vendus/, 'Valeur des autres produits vendus sur toute la journée, après comptage. Sobebra = total déclaré moins autres produits. Cette répartition conserve le cash et le Momo réellement reçus et le total de la journée.', 'closure'],
  [/situation de la serveuse/, 'A travaillé permet de saisir les montants remis. Repos correspond au repos hebdomadaire payé. N’a pas travaillé retire 1 000 FCFA de la paie pour cette journée.', 'daily'],
  [/^manquant/, 'Montant manquant constaté sur le papier de la serveuse. Saisissez 0 si le point est bon. Le montant crée sa dette et entre dans ses retenues sur salaire.', 'daily'],
  [/nom du client|numero du client|montant du par le client/, 'Identifiez le client par son nom et son numéro, puis indiquez le montant qu’il doit. Le lien avec la serveuse sert au suivi. Cette dette client n’est pas retenue sur son salaire.', 'daily'],
  [/prix pour|quantite du tarif/, 'Choisissez combien de bouteilles ou unités couvre le prix : 1 pour un prix unitaire, 3 pour trois bouteilles à 1 000 FCFA, ou une autre quantité. Le stock reste compté en bouteilles ou unités.', 'products'],
  [/prix de vente du lot/, 'Prix total du lot choisi dans « Prix pour ». Exemple : 1 000 FCFA pour 3 bouteilles donne exactement 2 000 FCFA pour 6. Un lot incomplet est calculé au prorata puis arrondi une seule fois au franc.', 'products'],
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
  [/credit client|client et contact|nom et contact/, 'Indiquez le crédit accordé et les coordonnées permettant son suivi. La dette reste à la charge du client ; elle n’est pas déduite du salaire de la serveuse.', 'daily'],
  [/serveuse|personne concernee/, 'Choisissez la personne à laquelle cette opération appartient. Le point du jour exige une situation pour chaque serveuse approuvée : travail, repos ou absence.', 'team'],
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
  else if (/valeur totale a justifier/.test(text)) body = 'Valeur du stock restant chez le gérant, plus son cash et son Momo encore détenus. Un dépôt au promoteur diminue les fonds et ce total ; il ne déduit pas une seconde fois le stock.';
  else if (/manquant/.test(text)) body = 'Montants non remis ou non justifiés sur les fiches. Pour une fiche détaillée : ventes moins cash, Momo, dépenses et crédits.';
  else if (/dette|regulariser|avance/.test(text)) body = 'Solde encore ouvert, après les remboursements et les retenues effectivement soldées. Il reflète la situation actuelle, toutes dates confondues.';
  else if (/stock.*achat|valeur.*achat/.test(text)) body = 'Quantités actuellement disponibles multipliées par le coût unitaire de référence des produits.';
  else if (/stock|marchandise/.test(text)) body = section === 'manager' ? 'Valeur de vente du stock restant sous la responsabilité du gérant, toutes dates confondues. Les marchandises confiées augmentent le solde ; le point de journée validé le diminue par famille. Les dépôts au promoteur diminuent uniquement les fonds détenus. Un ancien montant non classé est signalé et reste inclus dans le total du stock.' : 'Quantité ou valeur actuellement disponible dans tout le bar, réserve et comptoir compris. Les ventes et inventaires mettent ce stock à jour.';
  else if (/cash|momo|remis|encaisse/.test(text)) body = section === 'manager' ? 'Argent réellement détenu par le gérant dans ce mode, après les dépôts au promoteur. Un dépôt n’est pas une nouvelle vente.' : 'Montants effectivement remis sur les fiches validées de la période. Les dépôts et remboursements sont suivis séparément.';
  else if (/vente/.test(text)) body = 'Chiffre d’affaires des fiches validées de la date ou de la période affichée, aux tarifs conservés lors des ventes. Les fiches annulées sont exclues.';
  else if (/depense/.test(text)) body = 'Total des dépenses justifiées conservées sur les fiches validées de la période sélectionnée.';
  return { title: label, body, section };
}
