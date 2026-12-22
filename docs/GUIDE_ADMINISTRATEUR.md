# Guide administrateur — Comptoir

**Version documentée : saisie globale en montants et compte du gérant**  
**Langue : français**  
**Unité monétaire : franc CFA BCEAO (FCFA)**

> Ce guide décrit l'utilisation de l'application de gestion du bar. Les captures incluses dans la version PDF utilisent exclusivement des données fictives. Ne partagez jamais vos identifiants dans un document diffusé.

## 1. Objectif de l'application

Comptoir centralise quatre responsabilités :

1. la réserve centrale et le catalogue valorisé par casier ou carton ;
2. la marchandise confiée au gérant et les fonds qu'il détient ;
3. les fiches journalières saisies en montants globaux par serveuse ;
4. les dettes, remboursements, salaires, rapports et contrôles de sécurité.

Le gérant effectue la saisie quotidienne. L'administrateur configure l'établissement, les prix d'achat, les comptes, les droits, les salaires et les corrections sensibles.

## 2. Accès et rôles

### Administrateur

L'administrateur peut :

- configurer le nom et la localisation du bar ;
- créer les comptes et attribuer le rôle Administrateur, Gérant ou Sans accès ;
- définir les prix d'achat et de vente des casiers/cartons ;
- approvisionner et inventorier la réserve centrale ;
- confier les marchandises au gérant ;
- consulter les prix d'achat, les marges historiques et le journal d'audit ;
- modifier les salaires et payer les salaires ;
- approuver ou refuser les libérations demandées par un gérant ;
- corriger une remise, un dépôt ou une fiche avec une écriture inverse motivée ;
- modifier son propre nom dans **Paramètres → Mon compte**.

### Gérant

Le gérant peut :

- saisir les fiches de toutes les serveuses ;
- enregistrer les dépenses justifiées et les crédits clients ;
- consulter et régulariser les dettes autorisées ;
- enregistrer les dépôts au promoteur pour son propre compte ;
- effectuer l'inventaire en valeur de son comptoir ;
- proposer une embauche et demander la libération d'une serveuse en cours de journée, dans l'attente de l'approbation de l'administrateur ;
- consulter les rapports et l'historique opérationnel.

Le gérant ne voit pas les prix d'achat, ne crée pas de produit, ne modifie pas les salaires, ne crée pas de compte et ne corrige pas la remise initiale de marchandise.

### Sans accès

Un compte nouvellement créé ou suspendu reste sans accès jusqu'à l'attribution explicite d'un rôle par un administrateur.

## 3. Première configuration

### 3.1 Ouvrir l'application

1. Ouvrez l'adresse du site dans un navigateur récent.
2. Saisissez le nom d'utilisateur et le mot de passe fournis par l'administrateur du projet (un compte administrateur utilise son adresse e-mail).
3. Connectez-vous avec vos identifiants personnels. À sa première connexion, un gérant créé avec un mot de passe temporaire doit d'abord choisir son propre mot de passe.
4. Utilisez un mot de passe personnel long et ne le partagez pas.

Si l’application se verrouille, reconnectez-vous avec vos identifiants personnels.

### 3.2 Paramètres de l'établissement

Dans **Paramètres → Établissement**, renseignez :

- **Nom du bar** : nom affiché dans les rapports et les exports ;
- **Localisation** : ville ou adresse courte ;
- **Seuil d'alerte manquant** : niveau à partir duquel une dette attire l'attention ;
- **Plafond de dettes par serveuse** : solde maximal cumulé ;
- **Plafond d'avances** : limite spécifique aux avances sur salaire ;
- **Retenue maximale du salaire** : pourcentage maximal prélevé lors du paiement ;
- **Ventes à crédit** : autorisées ou désactivées.

Cliquez sur **Enregistrer les paramètres**. Les montants sont des entiers positifs en FCFA.

### 3.3 Créer les comptes

Dans **Paramètres → Comptes & rôles** :

1. pour un compte Gérant, cliquez sur **Créer un gérant** (ou sur **Créer un compte** puis choisissez **Gérant**) ;
2. saisissez le nom d'utilisateur et un mot de passe temporaire d'au moins 15 caractères ;
3. communiquez ces deux éléments directement au gérant : à sa première connexion, l'application l'oblige à choisir lui-même un nouveau mot de passe personnel avant d'accéder aux données ;
4. pour un compte Administrateur, cliquez sur **Créer un compte**, choisissez **Administrateur**, puis renseignez le nom, l'adresse e-mail et un mot de passe d'au moins 15 caractères.

Le nom d'utilisateur du gérant est reconnu à la connexion sans tenir compte des majuscules ni des accents.

Pour suspendre un compte, choisissez **Sans accès / suspendu** dans la liste de rôles et confirmez.

### 3.4 Modifier le nom de l'administrateur

Le nom affiché se modifie uniquement dans **Paramètres → Mon compte → Nom de l'administrateur**. Ce réglage ne change pas l'adresse e-mail ni le mot de passe. Une session active est requise.

## 4. Personnel

Dans **Personnel**, utilisez **Ajouter une serveuse** pour renseigner le nom, le téléphone, la personne de référence, la date de prise de service, le salaire et le jour de repos.

Le jour de repos est bloquant : au pointage, la serveuse est automatiquement en repos ce jour-là ; aucune absence ni prise de produits ne peut y être enregistrée. Le repos est refusé les autres jours de la semaine. Une fiche déjà validée sur ce jour-là est conservée pour ne jamais rejeter l'historique.

Le gérant peut ajouter une serveuse, mais son salaire est enregistré à zéro tant qu'un administrateur ne l'a pas défini. L'embauche proposée par le gérant reste en attente ; l'administrateur l'approuve ou la refuse avec un motif. L'administrateur ouvre ensuite le dossier de la personne et choisit **Modifier le salaire**.

Pour libérer une serveuse en cours de journée (faute grave, mauvaise conduite), ouvrez son dossier, cliquez sur **Libérer en cours de journée**, indiquez le motif et confirmez. Une demande envoyée par un gérant reste en attente : l'administrateur peut l'approuver ou la refuser avec un motif. Une fois approuvée, la serveuse est marquée **Libérée · ne travaille plus** et retirée automatiquement de l'effectif ; les anciennes fiches et les dettes restent conservées. L'administrateur peut aussi libérer directement, sans attente.

## 5. Catalogue par casier/carton

### 5.1 Créer un produit

Dans **Catalogue produits**, cliquez sur **Ajouter un produit** et indiquez :

- le nom ;
- la catégorie : Locale, Importée, Sans alcool ou Autre ;
- le **prix d'achat du casier/carton** ;
- la **valeur de vente du casier/carton**.

Les prix d'achat sont visibles par l'administrateur uniquement. Les nouvelles références utilisent l'unité casier/carton. Les anciens produits historiques peuvent conserver l'unité bouteille afin de ne pas réécrire les anciennes données.

### 5.2 Exemple de valorisation

Pour un produit vendu à **6 000 FCFA par casier** :

`10 casiers × 6 000 FCFA = 60 000 FCFA`

Cette valeur de vente est celle qui entre dans le compte du gérant lorsque les dix casiers lui sont confiés. Le prix d'achat sert au contrôle interne de l'administrateur et ne doit pas être transmis au gérant.

## 6. Réserve centrale et approvisionnements

Dans **Stock & inventaire**, la réserve centrale est séparée du compte du gérant.

### Approvisionner

1. cliquez sur **Approvisionner** ;
2. choisissez le produit ;
3. saisissez la quantité dans l'unité affichée ;
4. indiquez le fournisseur ou la référence du bon de livraison ;
5. validez.

L'opération ajoute la quantité à la réserve et crée un mouvement irréversible dans le journal. Pour une nouvelle référence, saisissez des casiers/cartons. Pour un ancien produit, respectez l'unité historique affichée.

### Inventorier

1. cliquez sur **Faire un inventaire** ;
2. choisissez le produit ;
3. saisissez la quantité réellement comptée ;
4. indiquez le motif du comptage ou de l'écart ;
5. validez.

L'inventaire ajuste la réserve centrale et conserve l'écart. Il ne modifie pas silencieusement la marchandise déjà confiée au gérant.

## 7. Compte du gérant

Le compte du gérant est un grand livre chronologique. Il distingue :

- **Marchandise encore au comptoir** : valeur de vente confiée moins la valeur globale prise dans les fiches ;
- **Cash détenu** : espèces remises au gérant moins les dépôts cash ;
- **Momo détenu** : Mobile Money remis au gérant moins les dépôts Momo ;
- **Valeur totale à justifier** : somme des trois soldes.

### Confier des casiers

Dans **Compte du gérant → Confier des casiers** :

1. choisissez chaque produit ;
2. saisissez le nombre de casiers/cartons ;
3. contrôlez la valeur affichée ;
4. saisissez une référence claire, par exemple « Bon livraison 14 » ;
5. validez.

La marchandise sort de la réserve centrale une seule fois. Une remise de dix casiers à 6 000 FCFA ajoute 60 000 FCFA au compte du gérant.

### Enregistrer une fiche

La fiche journalière retire la valeur de marchandise prise du compte du gérant et ajoute uniquement le cash et le Momo effectivement remis. Elle ne retire pas une seconde fois les bouteilles ou casiers de la réserve centrale.

### Enregistrer un dépôt

Dans **Enregistrer un dépôt**, choisissez Cash ou Mobile Money, indiquez le montant réellement remis au promoteur et conservez une référence. Le dépôt diminue uniquement le solde du mode concerné. Il ne crée pas de nouvelle vente et ne diminue pas une seconde fois la marchandise.

### Inventaire en valeur

L'inventaire en valeur compare la marchandise attendue au prix de vente avec la valeur réellement comptée. L'écart reste visible pour vérification ; il n'est pas attribué automatiquement à une serveuse et ne modifie pas le grand livre.

### Correction

Les remises et dépôts ne sont jamais modifiés ni supprimés. Un administrateur utilise l'icône d'annulation, fournit un motif d'au moins cinq caractères et crée une **écriture inverse**. L'original reste dans l'historique.

## 8. Fiche journalière en montants

Dans **Fiche du jour**, cliquez sur **Nouvelle fiche**. Une seule fiche validée est autorisée par serveuse et par date.

### Champs de la fiche

- **Date de la fiche** : date du cahier, jamais une date future ;
- **Serveuse** : personne en service à cette date ;
- **Compte du gérant** : compte auquel la fiche est rattachée, choisi par l'administrateur ;
- **Marchandise prise / vente totale** : montant global de la journée ;
- **Cash remis** : espèces réellement remises ;
- **Mobile Money remis** : montant réellement remis par Momo ;
- **Dépenses justifiées** : dépenses autorisées et documentées ;
- **Justification des dépenses** : référence obligatoire si une dépense est saisie ;
- **Dont produits importés** : montant global facultatif, jamais deviné ;
- **Clients à crédit** : nom, contact et montant de chaque client n'ayant pas encore payé ;
- **Rappel / observation** : information utile pour le suivi.

### Formule du manquant

La formule de la nouvelle fiche est :

`Marchandise prise − Cash − Momo − Dépenses − Crédits clients = Manquant`

Exemple :

`100 000 − 80 000 − 15 000 − 0 − 0 = 5 000 FCFA`

La fiche crée une dette de 5 000 FCFA au nom de la serveuse. Le manquant n'est pas saisi deux fois dans une dette manuelle.

### Crédit client

Chaque crédit client possède son propre nom, contact et montant. Si trois clients doivent respectivement 2 000, 3 000 et 1 000 FCFA, le total de la fiche est de 6 000 FCFA, mais les trois dossiers restent séparés pour le remboursement.

Les remboursements réduisent les soldes des dettes. Ils ne sont pas comptés comme de nouvelles ventes. Un remboursement lié à une fiche globale réintègre le cash ou le Momo dans le compte du gérant concerné.

### Validation et correction

Avant de valider, contrôlez les montants du cahier et le résultat orange du calcul. Une journée clôturée verrouille les fiches. Une correction avant clôture se fait par **Corriger cette fiche**, avec un motif ; la fiche initiale reste dans l'historique.

## 9. Dettes, remboursements et salaires

Dans **Dettes & manquants**, les dettes sont classées par nature : Manquant, Dette client, Avance sur salaire ou Autre retenue.

Pour rembourser :

1. ouvrez la dette ;
2. cliquez sur **Régulariser** ;
3. indiquez le montant partiel ou total ;
4. choisissez Cash ou Mobile Money ;
5. ajoutez une référence ;
6. confirmez.

Le solde restant est recalculé. Une retenue sur salaire ne peut pas dépasser le pourcentage configuré. Les dettes sont affectées dans l'ordre chronologique et un salaire déjà payé ne peut pas être payé deux fois pour le même mois.

## 10. Clôture quotidienne

Depuis le tableau de bord ou **Fiche du jour**, ouvrez **Clôture de la journée**.

1. contrôlez le nombre de fiches ;
2. vérifiez les remises, dépenses, crédits et manquants ;
3. justifiez les absences dans le rappel si nécessaire ;
4. partagez le récapitulatif si besoin ;
5. cliquez sur **Clôturer la journée**.

Après clôture, les nouvelles fiches et corrections concernant la date sont refusées. Les rapports n'utilisent que les fiches validées.

## 11. Rapports et graphiques

Les rapports proposent des vues de ventes, encaissements, serveuses, dépenses, manquants, crédits, dettes, stock et calendrier.

Les fiches globales alimentent les montants totaux. Elles ne permettent pas de déduire une marge exacte par boisson. Le graphique de détail produit historique utilise uniquement les anciennes fiches qui contiennent des lignes produits. Une part importée vide est affichée comme **non renseignée**, pas comme zéro.

Les périodes disponibles sont le jour, les sept derniers jours, le mois courant et les 90 derniers jours. Les courbes peuvent être regroupées par jour, semaine ou mois. Utilisez les flèches du clavier ou **Voir les chiffres** pour une lecture accessible.

Les exports PDF et Excel distinguent : marchandise prise, ventes déclarées, cash, Momo, total remis, dépenses, crédits clients, manquants et part importée renseignée. Un onglet Excel séparé conserve les clients à crédit à la validation.

## 12. Hors connexion et synchronisation

Après une première connexion avec Internet sur chaque appareil, le personnel, les produits, l’approvisionnement, les inventaires, les remises au gérant, les fiches, les remboursements, les dépôts, les salaires et les clôtures peuvent être enregistrés sans Internet selon les droits du compte. Les opérations restent chiffrées dans le navigateur. Les totaux et les stocks incluent les opérations locales applicables ; une bannière indique ce qui attend encore la confirmation du serveur.

Vous pouvez fermer puis rouvrir l’application hors connexion et la déverrouiller avec votre nom d’utilisateur (ou votre adresse e-mail pour un administrateur) et votre mot de passe habituels. Renouvelez votre connexion en ligne lorsque l’application le demande. Installez l’application sur l’écran d’accueil et ouvrez-la une première fois en ligne pour préparer son utilisation sans réseau.

Plusieurs personnes peuvent travailler simultanément avec leurs comptes. Les appareils connectés reçoivent automatiquement les modifications de l’équipe. Pendant une coupure, les nouvelles opérations restent uniquement sur l’appareil qui les a saisies.

Lorsque la connexion revient :

1. laissez l'application ouverte ;
2. si la bannière le demande, cliquez sur **Se reconnecter** pour renouveler la session serveur ;
3. cliquez sur **Vérifier** pour consulter les opérations en attente et contrôlez le résultat serveur ;
4. en cas de conflit, l'opération est marquée comme refusée et les suivantes sont suspendues. Retirez l’opération refusée, puis vérifiez celles qui en dépendaient avant de les ressaisir.

Ne supprimez pas les données du navigateur avant la synchronisation des opérations en attente. La création des comptes, les changements de droits, d’e-mail et de mot de passe nécessitent Internet. Aucun appareil ne peut transmettre ses nouvelles données à distance sans réseau.

## 13. Sécurité

- Utilisez un compte personnel et ne partagez pas votre mot de passe.
- Verrouillez les appareils utilisés pour la gestion.
- Fermez votre accès lorsque vous quittez un appareil partagé.
- Signalez rapidement une perte d’appareil ou un accès inhabituel.
- Vérifiez régulièrement les comptes autorisés et les opérations enregistrées.

Pour les réglages techniques ou une difficulté d’accès, contactez la personne chargée de la maintenance.

## 14. Dépannage

### « La mise à jour saisie en montants doit être installée »

Actualisez l’application. Si le message persiste, contactez la personne chargée de la maintenance avant de reprendre la saisie.

### Ancien écran d’authentification toujours visible

Rechargez l’application et acceptez la mise à jour proposée. Si l’ancien écran reste affiché, contactez la personne chargée de la maintenance.

### Une fiche reste en attente

Vérifiez Internet, reconnectez-vous si nécessaire, ouvrez **Vérifier** et lisez le motif de refus. Les totaux locaux restent provisoires jusqu’à synchronisation ; ne ressaisissez pas une opération qui peut encore être envoyée.

### Le montant dépasse la marchandise confiée

Ouvrez **Compte du gérant** et contrôlez les remises, fiches déjà saisies et éventuels dépôts. Une nouvelle fiche ne peut pas utiliser plus de marchandise que le solde disponible.

### Le dépôt est refusé

Le montant demandé est supérieur au cash ou au Momo encore détenu dans le compte, ou la référence est absente. Vérifiez le mode de paiement et le montant réellement remis.

### Le bouton de correction est indisponible

La journée est peut-être clôturée, la fiche a déjà été annulée, un remboursement existe déjà ou la fiche appartient à un autre compte gérant. Conservez la preuve et demandez une régularisation à l'administrateur.

### Les graphiques ne montrent pas une marge par produit

Une fiche saisie globalement ne contient pas de ventilation par boisson. L'application affiche les ventes globales et les montants importés éventuellement renseignés sans inventer de marge.

## 15. Contrôle mensuel conseillé

À la fin du mois, l'administrateur doit :

1. vérifier les comptes utilisateurs et suspendre les accès inutiles ;
2. comparer la réserve physique à **Stock & inventaire** ;
3. rapprocher le compte du gérant avec les reçus de dépôts ;
4. filtrer les dettes encore dues et les remboursements ;
5. préparer les salaires et vérifier la limite de retenue ;
6. exporter le rapport PDF et le classeur Excel ;
7. consulter le journal d'activité pour les corrections ;
8. vérifier les sauvegardes selon l’organisation de l’établissement.

## 16. Référence rapide des calculs

| Situation | Calcul |
|---|---|
| Valeur confiée | nombre de casiers × prix de vente du casier |
| Manquant d'une fiche | marchandise prise − cash − Momo − dépenses − crédits clients |
| Solde cash du gérant | remises cash − dépôts cash |
| Solde Momo du gérant | remises Momo − dépôts Momo |
| Solde de dette | montant initial − remboursements − retenues de salaire |
| Net de salaire | salaire de base + prime − retenue plafonnée |

**Support de vérification :** les données affichées sont celles enregistrées par le serveur. Toute correction doit laisser une référence et un motif.
