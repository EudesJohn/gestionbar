# Exécuter la livraison SQL complète

Le fichier prêt à copier est [supabase/livraison_complete.sql](../supabase/livraison_complete.sql).
Il contient intégralement les migrations 006 à 015, dans l’ordre, avec détection
des étapes déjà installées et une transaction commune. Les sources de référence
restent les fichiers de `supabase/migrations/`.

## Base concernée

Utiliser la base existante de Comptoir, avec ses migrations 001 à 005 déjà
installées. Le script vérifie ces prérequis avant les changements. Il accepte
également une base qui possède déjà 006, 007 ou une partie des étapes V4
complètement installées. Une étape reconnue n’est pas rejouée : le stock n’est
donc pas reconverti lors d’une seconde exécution.

La migration 007 est réexécutable et maintient le réglage actuel du projet :
l’authentification MFA n’est pas obligatoire. Les rôles, limites de session,
révocations et contrôles serveur du projet sont conservés.

## Exécution dans Supabase

1. Synchroniser les opérations en attente sur les appareils, puis fermer les
   anciennes sessions pendant la mise à jour.
2. Dans le projet Supabase concerné, ouvrir **SQL Editor → New query** avec le
   rôle `postgres`.
3. Ouvrir `supabase/livraison_complete.sql`, copier **tout le fichier**, puis
   l’exécuter en une seule requête. Il ne contient aucune variable à remplacer.
4. Le résultat final doit indiquer `Livraison SQL 006 a 015 terminee`, avec tous
   les contrôles à `true`.
5. Vérifier les familles, conditionnements et prix hérités dans le catalogue,
   puis enregistrer le comptage initial réel, réserve et comptoir compris.

## Base déjà à jour jusqu’à 012 : correctif des tests réels

Exécuter uniquement
[202612080013_live_qa_corrections.sql](../supabase/migrations/202612080013_live_qa_corrections.sql)
dans **SQL Editor**, avec le rôle `postgres`. Le résultat doit indiquer
`Correctif SQL 013 termine`. Le fichier est réexécutable et vérifie ses prérequis.

Ce correctif retire l’ambiguïté SQL qui empêchait d’annuler une fiche détaillée.
Il conserve les contrôles de journée clôturée, d’inventaire et de dette déjà
remboursée. Il enregistre aussi le conditionnement, le prix casier et le montant
des nouvelles remises au gérant. Les anciennes écritures restent conservées.

Une annulation déjà refusée reste visible dans les opérations en attente de
l’appareil qui l’a saisie. Après installation du correctif, ouvrir **Vérifier**,
puis utiliser **Réessayer cette opération** pour renvoyer la même demande avec
son identifiant d’origine. Les opérations suivantes attendent sa confirmation.
Ne pas supprimer les données locales pour résoudre ce refus.

## Base déjà à jour jusqu’à 013 : saisie rapide et détail des boissons

Exécuter
[202612090014_daily_product_totals.sql](../supabase/migrations/202612090014_daily_product_totals.sql)
dans **SQL Editor**, avec le rôle `postgres`. La migration ajoute la commande qui
enregistre les quantités totales vendues par boisson lors de la clôture, toutes
serveuses confondues. Les quantités déjà détaillées dans les fiches sont préremplies
et incluses dans le total. Les anciennes fiches et les écritures du compte gérant
restent conservées.

Exécuter ensuite le correctif 015 ci-dessous.

## Base déjà à jour jusqu’à 014 : correctif de clôture

Exécuter uniquement
[202612090015_daily_product_totals_fix.sql](../supabase/migrations/202612090015_daily_product_totals_fix.sql)
dans **SQL Editor**, avec le rôle `postgres`. Ce correctif supprime l’erreur
`column reference "item" is ambiguous` dans la validation des quantités et
réserve les coûts d’achat du rapport aux administrateurs. Il est réexécutable,
ne supprime aucune donnée et ne modifie ni les fiches, ni les dettes, ni le
compte gérant. La migration 014 déjà exécutée n’a pas à être relancée.

Une erreur de prérequis ou un état partiellement installé annule la transaction
commune. Le script ne supprime aucune table et ne remet pas la base à zéro.
Il n’ajoute aucun compte, mot de passe ou exemple métier. Les prix par casier
historiques sont convertis en prix unitaires entiers selon le conditionnement
connu ; les quantités, dénominations et prix originaux restent archivés.

Le fichier installe la partie base de données : familles, stock, inventaires,
statistiques, sanctions, périodes, paiements, versions de bulletins, RLS et audit.
Les écrans, l’export PDF, l’impression et le partage WhatsApp utilisent le code
de l’application et nécessitent sa publication correspondante.

## Régénérer et vérifier le fichier

```powershell
npm run build:sql
npm run test:sql
```

Ces tests emploient PostgreSQL embarqué (PGlite), sans connexion ni écriture dans
la base Supabase distante. Ils vérifient la mise à jour depuis plusieurs états,
la répétition sans reconversion du stock, la conservation des bulletins et
l’annulation complète si une étape intermédiaire est incohérente.
