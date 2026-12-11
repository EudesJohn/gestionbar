# Comptoir — guide des produits, du stock et de la paie

Tous les montants sont en FCFA entiers. Les données du mode démonstration sont fictives.

## Préparer le catalogue

Dans **Catalogue produits**, ajoutez ou modifiez chaque référence. Choisissez **Sobebra** pour les boissons comptées en casiers et bouteilles ; le conditionnement proposé est de 24 bouteilles. Indiquez le prix d’achat unitaire, le prix de vente unitaire et le prix de vente du casier. Pour **Autres produits**, indiquez les prix à l’unité.

Une modification du prix ne change pas les prix déjà conservés dans les fiches validées.

## Compter et approvisionner

Dans **Stock & inventaire**, choisissez **Faire un inventaire**, puis **Inventaire de départ**. Cochez les produits effectivement comptés et saisissez leurs quantités. Comptez la réserve et le comptoir ensemble. Pour Sobebra, **10 casiers et 2 bouteilles** représentent **242 bouteilles** avec un conditionnement de 24. **0 casier et 7 bouteilles** est une saisie autorisée.

Pour une livraison, utilisez **Approvisionner**. Indiquez le fournisseur, la référence du bon et le montant d’achat total. La valeur de vente et la valeur du stock après réception sont affichées.

Les inventaires suivants sont **périodiques**. Le tableau calcule le stock précédent, les entrées, le comptage actuel et la quantité vendue déduite. Exemple : **240 + 48 − 200 = 88 bouteilles**. L’écart compare cette quantité aux ventes déclarées depuis le précédent comptage. Les quantités et valeurs du comptage restent dans l’historique.

Une erreur de livraison ou de comptage se corrige par **Corriger par annulation**. Saisissez un motif détaillé. L’original reste visible et une écriture inverse restaure les quantités. Annulez d’abord les comptages plus récents si nécessaire, puis saisissez la bonne opération.

## Enregistrer la journée

Dans **Fiche du jour**, choisissez **Enregistrer le point d’une serveuse**. Sélectionnez son nom et sa situation. Pour **A travaillé**, recopiez son **cash remis**, son **Momo** et son **manquant**, avec 0 si le point est bon. Ajoutez, si nécessaire, les dettes clients : nom, numéro et montant. Le total est la somme de ces quatre postes. Il n’est plus nécessaire de saisir les prises de marchandises au préalable.

Enregistrez puis passez à la suivante. Chaque serveuse approuvée doit être renseignée. Une absence **N’a pas travaillé** retire **1 000 FCFA par jour**, quel que soit le salaire mensuel ; le repos habituel reste payé, à raison d’un jour par semaine. Le manquant saisi alimente sa dette et ses retenues. Une dette client reste liée à la serveuse pour le suivi, mais est exclue des nouvelles retenues de paie. Le pointage ne crée aucune absence rétroactive.

Après la dernière serveuse, indiquez la valeur des **Autres produits vendus**. Pour un total de **1 000 000 FCFA** dont **300 000 FCFA** d’autres produits, l’application classe **700 000 FCFA** en Sobebra et **300 000 FCFA** en autres produits. Le cash et le Momo réellement remis restent conservés et le total ne change pas. Validez puis téléchargez **Fiche journalière PDF** pour imprimer tous les noms, montants et situations. Les quantités par produit peuvent être complétées une seule fois après le point.

Le **Compte du gérant** suit la responsabilité de la marchandise et les fonds remis. Le tableau de bord présente les soldes **Sobebra** et **Autres produits**. La validation quotidienne les diminue immédiatement selon cette répartition ; une nouvelle remise les augmente. L’administrateur répartit le solde initial non classé à partir d’un inventaire réel. Une remise au gérant n’est pas une vente. Un dépôt au promoteur retire seulement l’argent déjà encaissé. Les anciennes prises restent consultables selon leurs règles historiques.

## Consulter les ventes et les gains

L’admin trouve **Ventes et gain par produit** sur le tableau de bord et dans les rapports. Choisissez la semaine ou le mois, la date de fin et la famille. Le classement se fait par quantité vendue. Le gain correspond aux ventes moins le coût des unités vendues. Exemple : **120 × (800 − 600) = 24 000 FCFA**.

Les boutons **PDF produits** et **Excel produits** exportent les chiffres de la sélection. Les anciennes fiches saisies seulement en montants restent dans les totaux financiers ; elles n’inventent pas de bouteilles ou de gain par produit.

Le filtre **Origine des ventes produits** distingue les ventes déclarées des ventes déduites des **comptages physiques**. Ces dernières sont rattachées à la date du comptage et couvrent l’intervalle depuis le précédent inventaire. Les deux sources ne sont jamais additionnées.

## Suivre les punitions

Dans **Punitions**, le gérant propose un avertissement, une amende ou une mise à pied. Il indique la serveuse, la date, la période de paie et le motif. Une mise à pied précise ses dates de début et de fin.

Seul l’admin valide ou annule. Une amende validée entre dans les retenues de la période, dans la limite configurée. Une mise à pied retire ses jours non rémunérés. Une annulation garde son motif et reste visible. Si la sanction a déjà affecté une paie, une régularisation est portée sur une période suivante.

Filtrez par serveuse pour consulter tout son historique, y compris les annulations.

## Préparer et payer un salaire

Dans **Salaires**, choisissez le mois et ouvrez la période de la serveuse. L’application distingue :

- la période travaillée ;
- la date prévue, affichée sous **À payer le…** ;
- les dates des versements réellement effectués.

Le délai par défaut est de **5 jours** après la fin de la période : janvier se termine le 31, donc le paiement est prévu le **5 février**. L’admin peut modifier le délai global dans **Paramètres** et le délai individuel dans **Réglages de la serveuse et absences**. Une période déjà ouverte garde son échéance.

Après le dernier jour travaillé, l’admin valide la période et sa fiche. Les mois complets sont payés au salaire mensuel entier. Une entrée ou un départ en cours de mois utilise le salaire mensuel divisé par 30, avec un plafond au salaire mensuel. Les absences non rémunérées se saisissent dans le même dossier.

Le net déduit les manquants non soldés, les dettes, les amendes validées et les avances, dans la limite du plafond. Exemple : **30 000 − 5 000 − 2 000 = 23 000 FCFA**. Le solde non retenu reste ouvert.

À partir de la date prévue, l’admin saisit un ou plusieurs versements cash ou Momo. Le reste dû reste affiché jusqu’au paiement total. Les notifications signalent les échéances proches et les retards.

Un remboursement reçu après clôture ne réécrit pas la fiche validée : la régularisation figure sur une période suivante, avec son origine.

Si le salaire avait déjà couvert la dette, ouvrez **Remboursement d’une dette déjà retenue sur salaire** dans le dossier de paie. L’argent reçu est tracé et la serveuse bénéficie d’une régularisation sur la période suivante, sans rendre la dette négative.

## Imprimer ou partager une fiche

Le dossier de salaire propose **PDF A4**, **Imprimer** et **WhatsApp**. Le document contient la période, l’embauche, les dates prévues et réelles, les jours, les ventes, les retenues, le net, les versements, les périodes déjà payées, les dettes encore ouvertes et une ligne de signature.

Sur un téléphone compatible, choisissez WhatsApp dans le menu de partage du PDF. Sinon, le fichier est téléchargé et un message WhatsApp propose un lien. Ce lien demande un compte autorisé du bar. Vous pouvez aussi joindre le PDF téléchargé dans WhatsApp.

La liste **Version de fiche** permet de revoir les documents précédents. Une correction exige un motif et crée une nouvelle fiche liée à l’ancienne. L’ancienne fiche reste intacte.

## Travailler sans connexion

Connectez-vous une première fois avec Internet sur chaque appareil. Les saisies peuvent ensuite être conservées sur cet appareil pendant une coupure. Une bannière indique les opérations encore à synchroniser. Les documents concernés sont provisoires jusqu’à confirmation du serveur.

Au retour d’Internet, reconnectez-vous si l’application le demande. En cas de refus, ouvrez **Vérifier** pour lire le motif ; les opérations suivantes sont suspendues pour protéger les soldes. Conservez les données du navigateur jusqu’à synchronisation.

Les droits, validations et montants sont revérifiés lorsque les opérations atteignent la base. Le gérant ne peut pas valider une punition ou modifier un salaire de base.

## Paramètres du personnel

Le délai de paiement et les retenues doivent être prévus dans le contrat de travail et respecter la loi. Ces paramètres sont modifiables par l’administrateur.
