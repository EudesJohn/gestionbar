# Comptoir

Application de gestion quotidienne d’un établissement : ventes, stock, personnel, dettes, salaires et rapports.

## Fonctionnalités

- Tableau de bord et rapports exportables.
- Suivi des opérations et de leur historique.
- Travail à plusieurs selon les droits attribués.
- Utilisation hors connexion avec synchronisation ultérieure.
- Contrôle quotidien de disponibilité de la base, même sans utilisateur connecté.
- Familles Sobebra / Autres produits, stock en bouteilles, inventaires et valeurs en FCFA.
- Quantités vendues, classement et gain par produit, exports PDF et Excel.
- Point direct de chaque serveuse : cash, Momo, manquant saisi et dettes clients ; présence obligatoire et répartition quotidienne Sobebra / Autres produits.
- Absence à 1 000 FCFA par jour, repos hebdomadaire payé, embauches soumises à l’admin et départs réservés à l’admin.
- Rapports complets journaliers, hebdomadaires et mensuels, filtrables par gérant et serveuse, avec tous les totaux.
- Punitions proposées par le gérant et validées par l’admin.
- Périodes de salaire, délai de paiement, versements partiels et bulletins A4 versionnés.
- Actions bloquées expliquées au clic : causes, étapes de correction et accès à l’écran préalable en conservant la saisie en cours.
- Stock par produit : disponible en réserve, confié au comptoir, total physique (disponible + confié = total), badges réserve vide/basse/à compter.
- Casses et fuites déclarées dans le point de la journée (motif, source réserve ou comptoir) : ni serveuse ni gérant débités, exclues des ventes et des manquants, déduites de l'inventaire.
- Cycle d'inventaire : inventaire de départ, théorique annoncé Sobebra / autres produits (total, réserve, comptoir), comptage des bouteilles pleines réserve + comptoir, manquant nouveau du comptoir imputé au gérant en dette reprise sur sa fiche de paie rattachée, surplus signalé sans crédit, compté devenu stock témoin.
- Boissons consignées dans le point de la journée : client et serveuse nommés, déjà payées (argent dans le point du jour, valeur sortie de la responsabilité du gérant sans double compte) ou à payer au retrait, mention de retrait avec la serveuse du retrait, historique du jour et en attente toutes dates, jamais comptées comme ventes ni manquants, identifiées à l'inventaire.
- Corrections · 5 h : modification ou suppression des opérations avec motif, contrôle de l’heure initiale par le serveur, recalcul transactionnel des opérations liées et archives des bulletins.

## Développement

```bash
npm ci
npm run dev
```

```bash
npm test
npm run build
```

La configuration et les consignes d’exploitation sont conservées séparément du dépôt.

Les étapes, migrations à appliquer et choix de calcul sont décrits dans [docs/ETAPES_LIVRAISON.md](docs/ETAPES_LIVRAISON.md). Le guide des nouveaux écrans est dans [docs/GUIDE_V4.md](docs/GUIDE_V4.md).

La livraison des explications de blocage et du journal « Corrections · 5 h », ainsi que l’état de son activation sur Supabase, est décrite dans [le rapport de déploiement du 11 décembre](docs/DEPLOIEMENT_CORRECTIONS_11_DECEMBRE_2026.md).

Le manuel complet est accessible dans l’application depuis **Aide & prise en main**, ainsi qu’en [HTML](public/manuel-utilisation.html) et en [PDF](public/manuel-utilisation.pdf). Les petites ampoules expliquent les actions, champs et indicateurs sans déclencher l’opération voisine. Les 15 chapitres et les documents exportés partagent le contenu de `src/content/user-guide.json` ; régénération : `npm run build:manual`.

Le [fichier SQL unique prêt à exécuter](supabase/livraison_complete.sql) regroupe les migrations 006 à 029 pour la base existante avec 001 à 005. Copiez tout ce fichier dans Supabase SQL Editor : il reconnaît les étapes déjà installées et applique les étapes manquantes en une transaction. Voir [les instructions Supabase](docs/EXECUTER_SQL.md). Régénération : `npm run build:sql` ; vérification locale : `npm run test:sql`.

```powershell
npm run test:e2e -- --workers=2
npm run test:offline
node scripts/build-feature-guide.mjs
```
