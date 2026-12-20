# Stock en réserve et saisie manuelle — 16 décembre 2026

Les champs numériques masquent les flèches d’incrémentation. La roulette retire le focus avant l’action native du navigateur ; les touches Haut/Bas ne changent plus les valeurs. La saisie et la validation numériques restent disponibles.

## Installation

Déployer le frontend avec la migration `202612160022_reserve_stock.sql`, ou exécuter le fichier généré `supabase/livraison_complete.sql` pour une base existante compatible. La migration est incluse dans `npm run build:sql`. Le frontend exige cette mise à jour avant une nouvelle remise sur une base en version 4.

Pour un produit sans remise historique active, la réserve initiale correspond au stock physique. Les produits associés à une ancienne remise active (y compris une remise globale sans détail) sont signalés « Réserve à compter ». Ils restent bloqués à la remise jusqu’au comptage réel de la réserve par l’administrateur. L’historique et les comptes en valeur sont conservés ; aucun doublon historique n’est annulé automatiquement.

## Fonctionnement

- Le stock physique reste le total du bar. La réserve est une partie de ce total ; le comptoir représente le reste, tous gérants réunis. Les comptes individuels continuent de suivre leur responsabilité en valeur par famille.
- Une livraison augmente le total et la réserve. Une remise diminue seulement la réserve et augmente le compte du gérant. Une autre remise ne peut pas réutiliser les mêmes quantités.
- Une annulation de remise suivie par cette version restaure la réserve si les produits sont encore disponibles au comptoir. Les anciennes annulations ne réintègrent pas des quantités historiques incertaines.
- Les ventes détaillées et inventaires continuent de déduire le total une seule fois. Les diminutions physiques sont d’abord imputées au comptoir, puis à la réserve si nécessaire. Après une vente directe de la réserve ou un écart de localisation, l’administrateur peut corriger la répartition avec « Compter la réserve ».
- Le comptage de réserve est une répartition physique, pas une vente ni une correction des comptes en valeur. Un écart de responsabilité se vérifie séparément dans l’historique du compte.
- Les modifications passent dans le journal des corrections de cinq heures. Un rejeu qui dépasserait la réserve est annulé intégralement. Les verrous et contrôles côté PostgreSQL protègent également les requêtes concurrentes.

Le stock physique par produit et par gérant n’est pas déduit des encaissements en valeur : ceux-ci ne permettent pas de connaître les boissons exactes vendues par chaque personne. Le détail physique au comptoir est donc global, tandis que la valeur confiée reste individuelle.

## Publication du 16 décembre 2026

Déploiement Vercel `dpl_B7QS7yB2xzVvC4ZyXvyiQQb8K2Po`, état **READY**, publié sur **https://gestionbar-amber.vercel.app**. Le déploiement a envoyé 73 fichiers applicatifs et publics, avec une empreinte de chaque source. Les scripts de nettoyage et fichiers privés sont exclus. Le manuel HTML/PDF a été régénéré avant l’envoi.

Le contrôle préalable authentifié a constaté `correctionVersion = 1` et `reserveVersion = 1` sur la base distante : aucune migration supplémentaire n’a été exécutée par l’agent pendant ce déploiement.

Les cinq contrôles en production ont réussi : connexion et version de base, colonnes de stock, saisie manuelle et roulette, nom du compte et présentation du transfert, affichage mobile. Aucune erreur JavaScript, aucune commande métier envoyée et données identiques avant/après vérification. Les preuves privées se trouvent dans `.local/reserve-release.json`, `.local/reserve-release-sources.json`, `.local/live-qa/agent-reserve-production.json` et `.local/reserve-production-integrity.json`.

Validation avant publication : 209 tests métier/PostgreSQL, 10 tests navigateur et compilation de production réussis.
