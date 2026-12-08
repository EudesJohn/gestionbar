# Fichier SQL unique de cette livraison

Le seul fichier à exécuter est [supabase/livraison_complete.sql](../supabase/livraison_complete.sql).
Il contient toutes les modifications des migrations 006 à 018, dans un bloc transactionnel. Il reconnaît les étapes déjà installées. Il n’est pas nécessaire de copier les migrations séparément.

## Exécution

1. Synchroniser les opérations en attente des appareils et fermer les anciennes sessions pendant la mise à jour.
2. Dans le projet Supabase existant de Comptoir, ouvrir **SQL Editor → New query**, avec le rôle `postgres`.
3. Copier **tout** `supabase/livraison_complete.sql` et l’exécuter en une seule requête. Aucune variable n’est à remplacer.
4. Le dernier résultat doit indiquer **Livraison SQL 006 a 018 terminee**, avec tous les contrôles `_ok` à `true`.
5. Se reconnecter à l’application publiée. La fiche doit proposer la serveuse et le montant des produits pris ; le nom du gérant connecté est affiché automatiquement.

Le fichier vise la base existante du projet, dont les migrations 001 à 005 sont déjà installées. Ces prérequis sont contrôlés avant tout changement. Une base partiellement installée provoque un refus et l’annulation de toute la transaction. Ce script n’est pas une réinitialisation de base et ne crée aucun compte, mot de passe ou jeu de démonstration.

## Changements compris

- Familles de produits, stock en bouteilles, inventaires, historiques, sanctions, périodes de paie et correctifs antérieurs.
- Prix d’une bouteille ou d’un lot : exemple **1 000 FCFA pour 3 bouteilles**, sans conserver un prix unitaire décimal arrondi.
- Attribution des nouvelles prises à la personne authentifiée ; les demandes historiques déjà en attente gardent leur attribution et leur identifiant.
- Plusieurs prises de marchandise pour une même serveuse et une même date.
- Point de journée par serveuse et gérant : cash, Mobile Money, dépenses justifiées, clients à crédit et manquant calculé. Les encaissements sont enregistrés une seule fois pour toutes les prises d’un point.
- Point de chaque gérant indépendant ; la dernière validation des comptes ferme la journée entière.
- Complément unique des quantités de produits après le point, sans modifier les encaissements ni les métadonnées de la clôture.
- Dépôts et comptages en valeur possibles après le point ; l’argent peut ainsi être déposé une fois qu’il a été reçu.
- Permissions, contrôle des rôles, demandes idempotentes, audit et coûts d’achat réservés à l’administrateur.

Les rapports PDF/Excel sont réalisés par l’application. Ils couvrent le jour, la semaine du lundi au dimanche ou le mois choisi, jusqu’à aujourd’hui pour une période en cours. Les rapports financiers sont filtrables par gérant et serveuse ; les quantités quotidiennes de produits concernent l’établissement entier.

Le fichier SQL est livré pour exécution par le propriétaire du projet. Sa génération et les tests locaux n’appliquent pas le schéma à Supabase distant. Si la base n’a pas encore reçu la migration, l’application signale la mise à jour nécessaire avant une nouvelle prise ou un tarif par lot.

## Vérification locale

```powershell
npm run build:sql
npm run test:sql
```

Les tests utilisent PostgreSQL embarqué (PGlite). Ils vérifient les mises à jour depuis plusieurs états de base, la répétition du fichier sans reconversion du stock, la conservation de l’historique, les prises répétées, les points avec plusieurs gérants, les crédits, les rejouements après perte de réponse et le complément des produits.
