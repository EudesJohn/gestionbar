# Complément client — point quotidien et responsabilité du gérant

Ce complément précise le parcours demandé dans le nouvel audio. Il remplace, pour les nouvelles journées après activation, la saisie préalable des montants de produits pris par chaque serveuse.

## Parcours retenu

1. Le gérant ouvre **Enregistrer le point d’une serveuse** et sélectionne son nom.
2. Il indique **A travaillé**, **Repos** ou **N’a pas travaillé**. Toutes les serveuses approuvées doivent être renseignées.
3. Pour celles qui ont travaillé, il saisit **cash remis**, **Momo**, **manquant**, puis les éventuelles **dettes clients** avec nom, numéro et montant.
4. Il enregistre et passe à la suivante. Un point à zéro reste autorisé ; le système ne déduit pas une absence d’un chiffre nul.
5. Après la dernière, il saisit la valeur des **Autres produits vendus**. Le reste du total est classé en **Sobebra**.
6. Il valide et télécharge la fiche journalière imprimable, avec tous les noms, les situations et les totaux.

## Calculs et responsabilités

- Total déclaré d’une serveuse = cash + Momo + manquant saisi + dettes clients.
- Manquant : dette de la serveuse, intégrée aux retenues de salaire selon les paramètres existants.
- Dette client : le lien à la serveuse permet le suivi de la vente ; le client doit l’argent. Elle est exclue des nouvelles retenues sur salaire.
- Absence **N’a pas travaillé** : retenue fixe de **1 000 FCFA par jour**. Les absences ou mises à pied déjà enregistrées ne font pas compter deux fois le même jour.
- Repos : un jour par semaine au jour habituel, sans la retenue d’absence.
- Sobebra du jour = total du point − autres produits du jour. Le classement conserve les sommes de cash et Momo réellement remises.
- Validation : débit unique des deux comptes de marchandises du gérant. Les sommes encaissées ont déjà été enregistrées dans les points individuels.
- Remise de marchandises : augmente les comptes concernés. Dépôt au promoteur : retire les fonds encaissés, sans créer de vente et sans déduire une seconde fois la marchandise.

Exemple : **2 000 000 FCFA confiés**, point de **900 000 FCFA** → **1 100 000 FCFA** de marchandise restante. Une nouvelle remise augmente ce solde.

## Personnel et historique

Le gérant peut proposer une embauche. L’administrateur confirme le salaire et la prise de service avant l’intégration à l’effectif. Seul l’administrateur peut enregistrer une fin de contrat. Les anciennes fiches, dettes, paies et bulletins restent conservés.

Les anciennes prises en attente sont terminées par le parcours historique. Le nouveau contrôle commence à l’installation ; il ne fabrique aucune absence sur les journées antérieures.

## Livraison technique

Les migrations 019 et 020 sont regroupées avec les précédentes dans **supabase/livraison_complete.sql**. La génération et les tests locaux ne modifient pas la base distante. Le déploiement et l’application de cette nouvelle livraison sont des étapes distinctes.

## Vérifications locales

- `npm test` : **171 tests réussis dans 17 fichiers**, dont les scénarios PostgreSQL, les droits et les rejouements sans doublon.
- `npm run test:e2e -- --workers=2` : **22 parcours réussis** ; saisie directe, absence, répartition des familles, export et impression sont couverts.
- `npm run test:offline` : **13 parcours réussis**, dont une saisie individuelle suivie du point, conservée après fermeture puis synchronisée une seule fois.
- PDF journalier contrôlé : noms, situations, montants, totaux et répartition présents ; **une page** sur l’exemple de huit serveuses. Les listes plus longues peuvent utiliser plusieurs pages.
- Manuel et guide HTML/PDF régénérés ; fichier SQL généré identique aux migrations sources.
- `npm run build` : compilation TypeScript, bundle Vite et génération PWA réussis.

Les nouvelles règles ne réécrivent pas les bulletins déjà validés. Les dettes clients éventuellement retenues sur une ancienne paie restent dans son historique ; une régularisation explicite est nécessaire si l’administrateur doit les corriger.

## Publication du 11 décembre 2026

L’utilisateur a demandé le déploiement de cette version. Le contrôle distant du **11 décembre 2026 à 15:22 UTC** confirme les migrations 019 et 020 déjà installées : `dailyControlVersion = 1`, `dailyReceiptVersion = 1`, registre des présences, statut d’approbation des embauches, mouvements par famille et points quotidiens des gérants disponibles. Aucune ancienne prise n’est en attente. Ce contrôle a seulement lu les données ; l’agent n’a pas exécuté le SQL ni créé d’opération métier.

Les 171 tests et la compilation ont été exécutés à nouveau avant publication. La cible est le projet Vercel **gestionbar**, lié au dépôt **EudesJohn/gestionbar**, branche **main**, avec l’adresse **https://gestionbar-amber.vercel.app**. L’identifiant du déploiement et les contrôles après publication sont conservés dans les preuves locales `.local/daily-receipts-release.json` et `.local/daily-receipts-verification.json`.

## Précision suivante — priorité au stock sur l’accueil

Le client demande que le stock soit la première information visible dès la connexion. Le tableau de bord et le compte gérant commencent désormais par **Valeur du stock Sobebra**, **Valeur du stock Autres produits** et **Valeur totale du stock restant**, au prix de vente. Le même composant calcule les soldes et les affiche sur les deux écrans. L’administrateur peut sélectionner un compte, y compris le sien lorsqu’il tient le comptoir ; la sélection est conservée entre ces deux pages.

Le stock représente le solde actuel, indépendamment de la date des ventes consultées. Un ancien montant non classé reste dans le total et est explicitement signalé. Les points non encore validés sont signalés avec leur montant à déduire. Une remise de marchandises augmente le stock ; le point validé le diminue ; un dépôt diminue uniquement les fonds et la valeur totale à justifier. Les règles comptables et les données existantes sont conservées. **Aucun nouveau SQL n’est nécessaire.**

Vérifications de ce correctif : **171 tests métier réussis**, **5 parcours navigateur réussis**, dont les rôles administrateur/gérant, le stock prioritaire, le changement de compte, la date passée, les anciens soldes non classés, la saisie et l’impression du point, les exports et les téléphones à 360 et 390 pixels. Compilation et manuel HTML/PDF régénérés. Le déploiement a été explicitement demandé par l’utilisateur ; ses preuves sont conservées dans `.local/manager-stock-release.json` et `.local/manager-stock-verification.json`.

## Quantités vendues et restantes en premier

Le client précise ensuite que le détail doit montrer **le nombre de chaque produit vendu et restant, en haut de l’écran**, sans prix. Un tableau permanent **Produit / Nombre vendu / Nombre restant** précède les cartes en valeur sur le tableau de bord et le compte gérant. Sobebra affiche les casiers et les bouteilles, avec le total en bouteilles ; les autres produits affichent les unités. La date des ventes suit celle de la page, le restant est le stock enregistré actuel. Recherche, filtre de famille et total des quantités sont disponibles.

Les quantités concernent tout l’établissement, comme Stock & inventaire. Elles ne sont pas attribuées artificiellement à un compte gérant lorsque les prises sont en montants. Les ventes sans détail produits sont signalées : les nombres connus sont conservés, et les quantités inconnues affichent « À renseigner ». Aucun changement de comptabilité ou de base SQL n’est nécessaire. Les preuves de ce redéploiement sont conservées dans `.local/manager-stock-details-release.json` et `.local/manager-stock-details-verification.json`.

Vérifications : **171 tests métier réussis**, **6 parcours navigateur réussis**, dont les quantités vendues et restantes, l’absence de prix dans le tableau, sa position avant les cartes en valeur, les filtres, la recherche, la navigation et le téléphone. Compilation et régénération du manuel réussies.

## Choix de la période des quantités

Le tableau en haut de l’écran permet de choisir **Jour, Semaine, Mois ou Personnalisée**. Les trois périodes calendaires utilisent la **Date des quantités** ; la période personnalisée expose **Date de début** et **Date de fin**, bornes incluses. La semaine court du lundi au dimanche et une période en cours s’arrête à aujourd’hui. Une date vide, future ou une fin antérieure au début affiche une explication et suspend les nombres vendus jusqu’à correction. Le nombre restant reste le stock actuel.

La période et ses dates sont conservées pendant la navigation entre le tableau de bord et le compte gérant et réinitialisées au changement de session. Les journées sans quantités connues sont signalées sur tout l’intervalle sélectionné. Les rapports produits validés remplacent les fiches détaillées du même jour pour éviter un double comptage. Les preuves du déploiement sont conservées dans `.local/stock-period-release.json` et `.local/stock-period-verification.json`. Aucune nouvelle migration SQL n’est nécessaire.

Vérifications : **171 tests métier réussis**, **7 parcours navigateur réussis**. Le scénario des périodes contrôle les bornes de jour, semaine, mois et intervalle personnalisé, les dates incluses, le remplacement des fiches par le rapport validé, le signalement des données manquantes, les dates vides/inversées/futures, le stock actuel inchangé et la conservation des dates entre pages, sur ordinateur et téléphone. Compilation et manuel HTML/PDF régénérés avec succès.

## Compte contenant les saisies du jour et remise à zéro ciblée

Un contrôle distant en lecture seule du 11 décembre confirme deux points directs sur le compte nommé **admin**, tandis que le formulaire s’ouvrait initialement sur le compte connecté **Bar resto admin**. Le formulaire choisit désormais le compte qui contient les points lorsque le compte connecté n’en contient aucun. Les choix indiquent le nombre de points et distinguent le compte connecté. Un message explique avant validation un stock confié insuffisant ou un solde non réparti par famille.

Le fichier **REINITIALISER_POINTS_11_DECEMBRE_2026.sql** est une opération de maintenance séparée, remise à l’utilisateur à sa demande ; il ne fait pas partie des migrations ni du déploiement et n’est pas exécuté par l’agent sur la base distante. Il cible les deux identifiants de fiches constatés, contrôle la date, le compte et les montants, refuse les remboursements/paies/clôtures ou les nouvelles saisies et archive les lignes avant suppression. Les stocks, comptes, autres dates, journal et reçus de commandes sont conservés. Les reçus empêchent de recréer les anciennes saisies lors d’un rejeu hors connexion. Quatre scénarios PostgreSQL locaux contrôlent la suppression ciblée, la conservation et le rejeu, ainsi que les refus sur remboursement, nouvelle fiche et point déjà validé.

Le contrôle navigateur reproduit un compte connecté vide face à un autre compte contenant les deux points : le bon compte est sélectionné et le stock insuffisant est expliqué. **175 tests métier et PostgreSQL réussis**, **8 parcours navigateur réussis**, compilation et manuel HTML/PDF réussis. Les preuves de publication sont conservées dans `.local/daily-account-visibility-release.json` et `.local/daily-account-visibility-verification.json`.
