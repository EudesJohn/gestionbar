# Livraison — produits, inventaires, statistiques, punitions et paie

Les modifications prolongent les tables et les mécanismes existants : `products`, `daily_sheets`, `sale_lines`, `stock_movements`, `debts`, `settlements`, `manager_ledger`, commandes transactionnelles, stockage chiffré et audit. Les anciennes migrations 001 à 007 et les anciennes écritures sont conservées.

## 1. Audit préalable

Le tableau « déjà fait / à modifier / à créer » a été remis avant l’implémentation. Le travail local qui existait au démarrage a été conservé. Les migrations disponibles au début imposaient une saisie globale en montants, des unités de stock différentes selon les produits et une paie mensuelle sans prorata. Ces formats restent lisibles dans l’historique.

## 2. Produits et stock en bouteilles

Fichiers créés :

- `supabase/migrations/202612070008_products_bottles_inventory.sql`
- `supabase/migrations/202612070012_stock_corrections.sql`
- `src/components/BottleStockPages.tsx`
- `src/components/ProductSheetForm.tsx`
- `src/lib/business.ts`
- `src/lib/feature-domain.ts`

Fichiers complétés : `src/types.ts`, `src/lib/domain.ts`, `src/lib/offline.ts`, `src/lib/seed.ts`, `src/store.tsx`, `src/components/Forms.tsx`, `src/components/Pages.tsx`, `src/components/ManagerAccount.tsx`, `src/components/SheetDetail.tsx`, `src/styles.css`.

Commandes :

```powershell
npm run dev
npx vitest run tests/features.test.ts tests/business.test.ts
npx playwright test tests/e2e/business.spec.ts tests/e2e/comptoir.spec.ts --workers=2
```

Choix appliqués :

- Sobebra : 24 bouteilles par casier par défaut, de 1 à 1 000 paramétrable. Autres produits : une unité, sans casier de vente.
- Prix casier initialisé à prix unitaire × conditionnement, éditable séparément. Sur une fiche, les casiers vendus au tarif casier sont explicitement indiqués ; le reste est vendu au tarif bouteille.
- Les 17 références actuelles sont conservées : les 16 boissons initiales et le yaourt. Le mode démo contient notamment 100 Voddy à 1 000 FCFA.
- Le stock physique couvre tout le bar, réserve et comptoir ensemble. Une remise au gérant transfère une responsabilité financière ; elle ne constitue pas une vente et ne retire pas une seconde fois les bouteilles.
- La fiche détaillée retire seulement les quantités vendues. Le reste « reçu − vendu » reste disponible.
- Un inventaire peut porter sur les produits effectivement comptés, 100 au maximum par opération. Le précédent comptage de chaque produit constitue sa base.
- Les comparaisons utilisent l’ordre d’enregistrement des opérations pour éviter de recompter une livraison ou une vente entre deux inventaires. Les dates de comptage sont conservées. La valorisation et les prix du comptage sont figés.
- Une quantité comptée supérieure au stock initial plus les entrées est refusée : enregistrer l’entrée manquante ou annuler le comptage erroné par écriture inverse.
- Fournisseur, référence, montant d’achat réel et valeur de vente d’une livraison sont conservés. Le coût de référence du produit reste paramétrable ; il n’est pas remplacé par un coût moyen implicite.
- Une annulation de livraison ou de comptage conserve l’original. Les comptages les plus récents doivent être annulés avant les précédents. Une livraison incluse dans un comptage exige d’abord l’annulation du comptage concerné.

## 3. Statistiques et gains

Fichiers créés :

- `supabase/migrations/202612070009_sales_statistics.sql`
- `src/components/ProductStatistics.tsx`
- `src/lib/product-export.ts`

Fichiers complétés : `src/components/Dashboard.tsx`, `src/components/ReportsPage.tsx`, `src/lib/analytics.ts`, `src/lib/exports.ts`.

Commandes :

```powershell
npx vitest run tests/features.test.ts tests/analytics.test.ts
npx playwright test tests/e2e/analytics.spec.ts --workers=1
```

Choix appliqués :

- Semaine du lundi au dimanche ; mois calendaires ; sélection d’une date de fin pour consulter une période passée.
- Classement par quantité vendue, puis chiffre d’affaires et nom. Gain = revenu réellement enregistré − coût unitaire conservé × quantité. Cela respecte aussi un éventuel tarif casier différent du prix bouteille.
- Quantités, meilleur produit et gains filtrables par famille sur le tableau de bord admin et les rapports ; exports PDF et Excel dédiés aux produits.
- Les montants globaux historiques restent dans les rapports financiers. Aucune quantité ni marge par produit n’est inventée pour ces fiches.
- Le filtre d’origine permet aussi les ventes déduites des comptages physiques. Leur quantité et gain sont calculés en SQL, rattachés à la date du comptage et jamais additionnés aux ventes déclarées, pour éviter un double comptage. La source par défaut reste les fiches détaillées.
- Les calculs SQL sont la référence serveur. Les aperçus sur les données locales permettent de travailler pendant une coupure et sont marqués provisoires lorsqu’une opération attend la synchronisation.

## 4. Punitions

Fichiers créés :

- `supabase/migrations/202612070010_punishments.sql`
- `src/components/PunishmentsPage.tsx`

Fichiers complétés : `src/App.tsx`, `src/components/Pages.tsx`, `src/types.ts`, `src/lib/domain.ts`, `src/lib/feature-domain.ts`, `src/lib/offline.ts`.

Commandes :

```powershell
npx vitest run tests/features.test.ts tests/privilege-escalation.test.ts tests/business.test.ts
npx playwright test tests/e2e/business.spec.ts --workers=1
```

Choix appliqués :

- Le gérant et l’admin peuvent proposer ; seul l’admin valide ou annule. Ces droits sont contrôlés par la base, y compris lors d’un appel API direct.
- Avertissement et mise à pied : montant nul. Amende : montant positif entier et période de paie explicite.
- Une amende validée réutilise le suivi des dettes et des retenues. Une mise à pied déduit ses jours non rémunérés. Le chevauchement avec une absence ou une autre mise à pied ne déduit jamais deux fois le même jour.
- Une annulation conserve son auteur et son motif. Une amende ou mise à pied déjà prise en compte dans une paie entraîne une régularisation positive sur une période suivante, sans réécrire le bulletin validé.

## 5. Paie différée et bulletin imprimable

Fichiers créés :

- `supabase/migrations/202612070011_pay_periods_and_payslips.sql`
- `src/components/PayrollPeriods.tsx`
- `src/lib/payslip-export.ts`

Fichiers complétés : `src/App.tsx`, `src/components/Pages.tsx`, `src/components/Forms.tsx`, `src/types.ts`, `src/styles.css`, `src/lib/feature-domain.ts`, `src/lib/business.ts`, `src/lib/seed.ts`.

Commandes :

```powershell
npx vitest run tests/features.test.ts tests/business.test.ts
npx playwright test tests/e2e/business.spec.ts --workers=1
```

Choix appliqués :

- Délai global de 5 jours, entre 0 et 90 ; dérogation par serveuse réservée à l’admin. Une période ouverte conserve son salaire de référence et son délai, même si les paramètres changent ensuite.
- Travail compris entre les dates d’embauche/de départ et les limites du mois. Le départ d’une serveuse recalcule la fin et l’échéance de ses périodes encore ouvertes.
- Une période se clôture après son dernier jour. Les versements sont autorisés à partir de la date prévue. Le mois de janvier se termine le 31 janvier : + 5 jours = 5 février.
- Salaire journalier conceptuel = salaire mensuel ÷ 30. Aucune valeur monétaire décimale n’est enregistrée. Le prorata est calculé sans arrondi intermédiaire puis arrondi à l’entier inférieur. Un mois complet vaut le salaire mensuel entier, y compris en février ou sur 31 jours ; les jours non rémunérés sont déduits sur la base de 30 jours.
- Plafond de retenue existant conservé à 50 % par défaut, modifiable par l’admin. Il couvre ensemble manquants, dettes, amendes et avances. L’excédent reste ouvert.
- À la clôture, les retenues sont réservées. Elles ne peuvent pas être attribuées à deux périodes. Elles soldent les dettes lorsque le salaire est entièrement payé, ou immédiatement lorsque le net est nul.
- Un remboursement externe d’une retenue réservée après clôture ne change pas le net figé : une régularisation positive est affectée à la prochaine période non clôturée. Son origine figure sur la paie suivante.
- Si la dette avait déjà été couverte par un salaire entièrement payé, un remboursement tardif est enregistré séparément, sans rendre le solde négatif, et régularisé sur la période suivante. Le dossier de salaire propose cette saisie. Un même montant ne peut pas être remboursé deux fois.
- Paiements multiples cash/Momo, reste dû et statuts dérivés des versements. Alertes dans les notifications admin à J−2 et en retard, y compris pour la période du mois précédent encore à préparer.
- Chaque validation, versement et correction produit une nouvelle version de fiche. Les anciennes versions sont immuables, avec les noms, prix, dettes ouvertes et historique tels qu’ils étaient lors de la validation.
- Une correction enregistre l’inverse du net précédent et le nouveau net, avec motif. Le nouveau net ne peut pas être inférieur au total déjà versé.
- Numéro serveur unique `PAIE-année-numéro`. Les aperçus locaux sont identifiés comme provisoires ; les documents de démonstration portent un numéro DEMO.
- PDF A4 et impression navigateur, éventuellement plusieurs pages selon l’historique. La signature est une ligne à signer sur le document.
- Sur les téléphones compatibles, partage du fichier PDF par le menu de partage, où WhatsApp peut être choisi. Sinon, téléchargement du PDF et composition WhatsApp avec lien vers la version exacte, accessible avec un compte autorisé du bar.
- Le texte contractuel demandé figure dans les paramètres. Aucun avis juridique n’est ajouté à l’application.

## Vérifications communes

Fichiers créés : `tests/features.test.ts`, `tests/business.test.ts`, `tests/e2e/business.spec.ts`.

Fichiers complétés : `package.json`, `tests/e2e/comptoir.spec.ts`, `tests/offline/offline.spec.ts`, `playwright.config.ts`, `playwright.offline.config.ts`, `README.md`, `vite.config.ts`.

Documentation et documents créés : `docs/ETAPES_LIVRAISON.md`, `docs/GUIDE_V4.md`, `scripts/build-feature-guide.mjs`, `public/guide-v4.html`, `public/guide-v4.pdf`. Le guide PDF est accessible depuis l’aide et conservé dans le cache de l’application pour les coupures.

```powershell
npm test
npm run build
npm run test:e2e -- --workers=2
npm run test:offline
```

Les tests SQL exécutent réellement les migrations sur PostgreSQL embarqué (PGlite) avec les rôles `anon` et `authenticated`. Ils vérifient les exemples chiffrés, les permissions, l’audit, les écritures inverses, les versions de bulletins et les régularisations. Les tests métier vérifient les aperçus hors connexion. Playwright vérifie les parcours de saisie, les exports et l’impression.

Résultats de validation obtenus pendant la livraison :

| Vérification | Résultat |
|---|---|
| Suite `npm test` | 13 fichiers, 117 tests réussis lors de l’exécution complète |
| Tests métier et SQL après le dernier correctif de paie : `npx vitest run tests/features.test.ts tests/business.test.ts` | 18 tests réussis, dont un cas supplémentaire de correction d’un salaire partiellement payé |
| Suite navigateur : `npm run test:e2e -- --workers=2` | 10 scénarios réussis |
| Contrôle supplémentaire des exports par famille : `npx playwright test tests/e2e/business.spec.ts --grep family-filtered --workers=1` | Réussi ; lecture du classeur Excel, contrôle des quantités et montants entiers et du PDF produit |
| `npm run test:offline` | 6 scénarios réussis, dont les nouveaux inventaires, punitions et paiements partiels |
| `npm run build` après le dernier correctif | Réussi ; compilation TypeScript, construction Vite et cache PWA |

Les exécutions ciblées recouvrent une partie de la suite complète ; les nombres du tableau ne sont pas à additionner. Le cas supplémentaire est inclus dans le script `npm test` pour les prochaines exécutions. Aucun de ces contrôles n’a modifié la base distante.

## Activation sur la base Supabase existante

Les nouvelles migrations sont versionnées et testées localement ; leur présence dans le dépôt ne les applique pas à un projet distant.

Pour une exécution dans SQL Editor, le [fichier SQL complet](../supabase/livraison_complete.sql) rassemble les migrations 006 à 015 avec leurs contrôles de prérequis et une transaction commune. Il convient à la base existante après 001 à 005 et détecte les étapes déjà installées. Les consignes sont dans [EXECUTER_SQL.md](EXECUTER_SQL.md). Génération : `npm run build:sql` ; vérification PostgreSQL locale : `npm run test:sql`.

La migration 014 active le rapport des quantités totales vendues par boisson lors de la clôture, toutes serveuses confondues. Les quantités déjà saisies par produit sont incluses et les fiches au montant global sont complétées au niveau de la journée. Les montants des fiches et du compte gérant restent inchangés.

La migration 015 corrige une référence SQL ambiguë qui empêchait la validation de ce rapport et réserve les coûts d’achat des totaux enregistrés à l’admin. Elle est réexécutable et ne réécrit aucune donnée métier.

1. Synchroniser les opérations en attente des appareils encore sur l’ancienne version, puis fermer ces anciennes sessions pendant la mise à jour.
2. Appliquer, après 001 à 007, les fichiers 008 à 015, dans cet ordre, via le mécanisme de migrations habituel du projet ou l’éditeur SQL Supabase.
3. Publier le build de l’application et accepter sa mise à jour sur les téléphones.
4. Vérifier les familles et prix du catalogue, puis effectuer un inventaire initial de tout le stock physique, comptoir compris.

La migration conserve les anciennes dénominations et quantités dans des tables d’historique, sans réécrire les fiches de vente ou les paiements passés. Les anciens prix par casier sont divisés par leur conditionnement connu et arrondis au FCFA le plus proche. Lorsque l’ancienne version ne renseignait que « 1 casier/carton », un conditionnement de migration est choisi ; ces références doivent être vérifiées au passage à la nouvelle version. Le catalogue et le comptage initial permettent cette vérification sans changer l’historique.

Pour tester la démonstration sans accès à la base réelle :

```powershell
npm run dev -- --mode e2e --port 5174
```

Le mode `e2e` utilise uniquement les données fictives locales. Le guide utilisateur de cette version est dans `docs/GUIDE_V4.md`.
