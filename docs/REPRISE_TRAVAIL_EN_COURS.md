# Rapport d’activité et reprise — prises, point de journée et rapports

Mis à jour le **8 décembre 2026**. Ce fichier est le point d’entrée pour reprendre le travail dans une nouvelle session. Il ne contient aucun secret ni identifiant de connexion.

**Complément du 11 décembre 2026 :** le nouvel audio précise une saisie directe du cash, du Momo, du manquant et des dettes clients, suivie d’une répartition Sobebra / Autres produits. Voir [le complément, ses règles et sa publication](COMPLEMENT_AUDIO_11_DECEMBRE.md). Les migrations 019 et 020 sont regroupées dans le fichier SQL complet et leur installation distante a été vérifiée le 11 décembre à 15:22 UTC, sans écriture métier. Le déploiement a été demandé par l’utilisateur ; ses preuves figurent dans `.local/daily-receipts-release.json` et `.local/daily-receipts-verification.json`. Les informations ci-dessous concernent la livraison précédente.

## Demande et autorisation

Terminer les modifications commencées, conserver le travail existant, rédiger ce rapport avant la publication, fournir **un seul fichier SQL**, pousser sur GitHub et déployer la version de production Vercel. L’utilisateur a confirmé la poursuite après un redémarrage du serveur.

## État fonctionnel réalisé

- La nouvelle fiche enregistre **la serveuse et le montant total des produits pris**, à la date choisie. Le gérant est automatiquement la personne connectée, y compris un administrateur qui tient son propre comptoir. Il n’y a aucun sélecteur de gérant sur cette fiche.
- Une serveuse peut prendre de la marchandise plusieurs fois dans la même journée. Les prises restent consultables séparément et leurs montants sont additionnés.
- Le bouton **Point de la journée** est visible en haut du tableau de bord et de Fiche du jour. Le point affiche toutes les prises regroupées par serveuse et compte gérant, puis recueille cash, Mobile Money, dépenses justifiées et crédits clients (noms, contacts et montants).
- Le manquant est calculé sur le total des prises : **marchandise − cash − Mobile Money − dépenses − crédits**. Il devient automatiquement une dette de la serveuse. Les montants du point sont conservés une seule fois, sur une référence commune aux prises.
- Chaque gérant pointe son compte. Si d’autres comptes ont encore des prises en attente, son point est enregistré et la journée reste ouverte ; la dernière validation ferme la journée entière. L’administrateur peut pointer les différents comptes.
- Une prise peut être annulée avec motif avant son point. Les montants d’un point enregistré sont verrouillés. Les nouvelles prises sont refusées pour une serveuse déjà pointée sur le même compte à cette date.
- Dépôts au promoteur et comptages en valeur restent disponibles après le point : le gérant peut remettre l’argent réellement reçu. Les dépôts ne sont pas de nouvelles ventes.
- Les quantités vendues par produit peuvent être saisies au point ou complétées **une seule fois après le point financier**. Le total doit correspondre aux montants des fiches ; le complément ne modifie ni les encaissements, ni les dettes, ni les métadonnées de clôture.
- Les tarifs acceptent un prix entier pour un lot, par exemple **1 000 FCFA pour 3 bouteilles**. Le calcul conserve le ratio et arrondit seulement le total d’une ligne au franc. Les tarifs historiques restent figés.
- Les erreurs disposent d’une ampoule expliquant la cause, le message exact et l’endroit à corriger. Les aides contextuelles et le manuel ont été adaptés au nouveau fonctionnement.

## Rapports et exports réalisés

- Rapports **journaliers, hebdomadaires et mensuels**, par périodes calendaires : semaine du lundi au dimanche, mois entier passé, période en cours arrêtée à aujourd’hui.
- Filtres gérant et serveuse. Le rapport d’un gérant connecté est limité à son compte dans cette page. Les filtres des rapports financiers sont appliqués aux écrans et exports.
- Totaux par gérant, serveuse et jour : nombre de prises, marchandise, ventes déclarées, cash, Mobile Money, total rapporté, dépenses, crédits, manquants, prises à pointer, remises, dépôts et remboursements lorsqu’ils sont attribuables au compte.
- Le PDF et Excel contiennent la synthèse, chaque prise avec référence/heure/gérant, les points regroupés, les justificatifs de dépenses, les clients à crédit, les dettes et soldes actuels, les règlements, le journal signé des comptes gérants, leurs soldes aux bornes de période, le détail des remises, les comptages en valeur, les produits connus, les paiements de salaire accessibles et les observations des clôtures.
- Le PDF produits et Excel produits contiennent les totaux par produit et jour, les détails quotidiens, quantités, casiers inclus, prix et quantité du tarif, prix casier, ventes et, pour l’administrateur, coûts et gains. Ils utilisent les mêmes détails locaux que le tableau, évitant un export divergent d’une lecture distante.
- Les rapports produits concernent l’établissement entier : un montant seul n’invente aucune répartition par boisson. Les journées sans quantités sont explicitement signalées **incomplètes**. Les opérations non synchronisées et prises non pointées sont signalées **provisoires**.
- Les remboursements et dépôts sont séparés des ventes. Les dettes affichent leurs montants initiaux et leurs soldes au moment de l’export, pas des soldes historiques reconstruits.

## Fichier SQL unique

**Fichier unique de référence : `supabase/livraison_complete.sql`. Installation confirmée sur Supabase distant.** Il regroupe toutes les modifications 006 à 018 dans une transaction, reconnaît les étapes déjà installées et refuse un état partiel. Les migrations sources restent dans `supabase/migrations/`.

La base existante doit déjà avoir les migrations 001 à 005. La livraison ne crée aucun compte ni jeu d’exemple. Elle préserve les anciennes demandes déjà en attente et leurs identifiants.

Après la publication, l’utilisateur a confirmé avoir déjà exécuté le SQL. Le contrôle distant du **8 décembre 2026 à 19:24 UTC** confirme les colonnes `price_quantity`, `collection_status` et `collection_sheet_id`, ainsi que les versions attendues : sécurité 1, calcul 3, fonctionnalités 4, rapport quotidien 1, prix par lot 1, gérant connecté 1 et point de journée 1. Le calcul SQL donne exactement 1 000 FCFA pour 3 bouteilles et 2 000 FCFA pour 6. **L’agent n’a pas réexécuté le SQL ni créé de données métier pour ce contrôle.** Voir `docs/EXECUTER_SQL.md` pour une installation sur une autre base.

## Vérifications et corrections

- Rapport initial rédigé avant la poursuite et la publication. Les six erreurs de compilation présentes au démarrage ont été résolues.
- Correction du contrôle historique qui comparait chaque prise isolément au lieu de son point regroupé.
- Correction de l’attribution automatique dans la migration 017 et des rejouements de la livraison SQL après installation de 018.
- Correction d’une concaténation PostgreSQL qui refusait un crédit client avec contact ; couverte par un point de plusieurs gérants.
- Correction de la prévisualisation d’un prix négatif : la validation du champ reste utilisable sans faire planter l’écran.
- Vérification ciblée récente : **55 tests passent** (métier, rapports et PostgreSQL), y compris plusieurs prises, deux gérants, crédits avec contact, conservation des montants, doublons de commande, complément produits et dépôt après point.
- `npm run build:sql` et `npm run build:manual` ont été exécutés. Le manuel HTML/PDF contient les 15 chapitres actualisés.
- Validation finale réussie : `npm test` — **151 tests / 15 fichiers** ; `npm run test:e2e -- --workers=2` — **22 parcours réussis** ; `npm run test:offline` — **12 parcours réussis** ; `npm run build` — compilation TypeScript, Vite et PWA réussie.
- Le contenu de `supabase/livraison_complete.sql` est strictement identique au générateur. `git diff --check` ne signale aucune erreur de format.
- Vérification connectée après installation du SQL : **9 contrôles réussis en production**, avec une connexion réelle et lecture des données Supabase. Formulaire de prise sans choix du gérant ni encaissement, point de journée visible et ouvrable, filtres gérant et serveuse utilisables, rapports adaptés au téléphone.
- Aux trois périodes (jour, semaine, mois), les exports Excel ont été lus et leurs totaux par serveuse et gérant comparés aux données Supabase ; les PDF financiers et produits ont été téléchargés et reconnus valides. **0 erreur JavaScript, 0 commande métier envoyée et données identiques avant/après le contrôle.**

## Publication et reprise technique

- Dépôt : `https://github.com/EudesJohn/gestionbar`, branche de production **main**.
- Projet Vercel : **gestionbar**. Site : `https://gestionbar-amber.vercel.app`.
- Code de cette livraison commité et poussé sur `main` : **`727929677cf0b85d2b845e1cdaf9b2eb6184603f`**, message `Complete daily takes, reconciliation and detailed period reports`.
- Déploiement de ce code : **`dpl_HRwESem7DG4SLs5DMetL4Uv36ueL`**, état **READY**, alias `gestionbar-amber.vercel.app`. Le commit du déploiement et la cible de production Vercel ont été contrôlés.
- Publication documentaire suivante vérifiée avant le contrôle connecté : commit **`f21d0bc59e933ba923201e27f63db552cc229bfc`**, déploiement **`dpl_FwvrMeSocjn8EHaCwQ8grLCrx7oL`**, état **READY**. Le code applicatif est identique à la livraison ci-dessus.
- Vérification réelle de production réussie : application, manifeste, service worker, manuel HTML et PDF accessibles ; PDF reconnu `%PDF` ; endpoint keep-alive protégé sans authentification (`401`). Le bundle publié contient `sheet.issue`, `day.products`, les rapports gérants et les références de points regroupés.
- Navigateur en production : connexion réelle, formulaires et exports vérifiés sur les données existantes, largeur adaptée au téléphone, **0 erreur JavaScript**. Aucun compte ni donnée métier n’a été créé pour ce contrôle. Les enregistrements de nouvelles transactions restent couverts par les tests locaux ; ils n’ont pas été rejoués sur la comptabilité réelle.
- L’accès Vercel local a été renouvelé avec le client existant après expiration ; aucun secret n’a été imprimé ni ajouté au dépôt.
- Le fetch Git normal a échoué sur un ancien proxy local. La commande suivante a réussi : `git -c http.proxy= -c http.sslBackend=schannel fetch origin main`. Aucune nouvelle modification distante n’était présente.
- Contrôle des fichiers suivis et du bundle navigateur : **186 fichiers vérifiés, aucun secret ni fichier privé détecté**. Les scripts et preuves d’exploitation restent dans `.local/`, exclu de Git.
- Ce rapport a été actualisé après la vérification de publication ; les éventuels commits documentaires ultérieurs conservent le même code applicatif.

## Fichiers essentiels

- Saisie / point : `src/components/AmountSheetForm.tsx`, `DailyPointForm.tsx`, `Pages.tsx`, `Dashboard.tsx`, `SheetDetail.tsx`.
- Domaine et synchronisation : `src/lib/domain.ts`, `business.ts`, `offline.ts`, `src/store.tsx`, `src/types.ts`.
- Rapports : `src/components/ReportsPage.tsx`, `ProductStatistics.tsx`, `src/lib/reports.ts`, `report-export.ts`, `product-reports.ts`, `product-export.ts`.
- SQL : migrations `202612100016_product_lot_prices.sql`, `202612100017_connected_sheet_manager.sql`, `202612100018_daily_collection_and_repeat_issues.sql`, générateur `scripts/build-sql-release.mjs`.
- Vérification : `tests/reports.test.ts`, `features.test.ts`, `business.test.ts`, `sql-release.test.ts`, `tests/e2e/reports.spec.ts`, `comptoir.spec.ts`, `lot-prices.spec.ts`, `tests/offline/offline.spec.ts`.

## Reprise dans une nouvelle session

Le développement, la publication et le contrôle de l’installation Supabase sont terminés. **Le SQL a déjà été installé : aucune exécution supplémentaire n’est attendue pour cette livraison.** Le site et les versions de la base sont alignés.

Les contrôles de consultation et d’export ont été réalisés sur les vrais comptes. La création de prises, la validation des encaissements et la dette issue du manquant ont été testées localement ; ne pas les annoncer comme des écritures effectuées en production. Une nouvelle session peut poursuivre à partir des demandes de l’utilisateur sans réinstaller le SQL ni recommencer les travaux terminés.

Pour retrouver les preuves locales : `.local/point-reports-release.json`, `.local/point-reports-verification.json`, `.local/point-reports-supabase-verification.json` et `.local/point-reports-connected-verification.json`. Les clients existants `.local/publish-point-reports.mjs` et `.local/verify-point-reports-release.mjs` vérifient le commit exact et l’alias de production ; les scripts `verify-point-reports-supabase.mjs` et `verify-point-reports-connected.mjs` contrôlent la base et les écrans sans commande métier. Ces fichiers privés ne sont pas nécessaires au fonctionnement du site et ne doivent pas être ajoutés au dépôt public.
