# Fichier SQL unique de cette livraison

Le seul fichier à exécuter est [supabase/livraison_complete.sql](../supabase/livraison_complete.sql).
Il contient toutes les modifications des migrations 006 à 030, dans un bloc transactionnel. Il reconnaît les étapes déjà installées. Il n’est pas nécessaire de copier les migrations séparément.

## Exécution

1. Synchroniser les opérations en attente des appareils et fermer les anciennes sessions pendant la mise à jour.
2. Dans le projet Supabase existant de Comptoir, ouvrir **SQL Editor → New query**, avec le rôle `postgres`.
3. Copier **tout** `supabase/livraison_complete.sql` et l’exécuter en une seule requête. Aucune variable n’est à remplacer.
4. Le dernier résultat doit indiquer **Livraison SQL 006 a 030 terminee**, avec tous les contrôles `_ok` à `true`.
5. Publier puis ouvrir l’application actualisée. Le point de la journée propose les rubriques « Casses et fuites » et « Boissons consignées » ; l’inventaire annonce le théorique Sobebra / autres produits et l’administrateur peut valider l’inventaire du comptoir avec imputation du manquant nouveau.

Le fichier vise la base existante du projet, dont les migrations 001 à 005 sont déjà installées. Ces prérequis sont contrôlés avant tout changement. Une base partiellement installée provoque un refus et l’annulation de toute la transaction. Ce script n’est pas une réinitialisation de base et ne crée aucun compte, mot de passe ou jeu de démonstration.

## Changements compris

- Familles de produits, stock en bouteilles, inventaires, historiques, sanctions, périodes de paie et correctifs antérieurs.
- Prix d’une bouteille ou d’un lot : exemple **1 000 FCFA pour 3 bouteilles**, sans conserver un prix unitaire décimal arrondi.
- Attribution des nouvelles prises à la personne authentifiée ; les demandes historiques déjà en attente gardent leur attribution et leur identifiant.
- Plusieurs prises de marchandise pour une même serveuse et une même date.
- Point de journée par serveuse et gérant : cash, Mobile Money, dépenses justifiées, clients à crédit et manquant calculé. Les encaissements sont enregistrés une seule fois pour toutes les prises d’un point.
- Point de chaque gérant indépendant ; la dernière validation des comptes ferme la journée entière.
- Pointage quotidien obligatoire à partir de l’installation, sans créer rétroactivement d’absences ; chaque journée d’absence déclarée entraîne 1 000 FCFA de retenue sur le salaire.
- Demandes d’embauche faites par le gérant et soumises à l’approbation de l’administrateur ; débauchage réservé à l’administrateur.
- Suivi distinct de la marchandise à charge pour Sobebra et Autres produits, avec répartition initiale des soldes historiques par l’administrateur.
- À partir de l’installation de 020 : saisie directe de chaque serveuse (cash, Momo, manquant saisi, dettes clients avec nom et numéro), sans prise préalable de marchandise. Les anciennes prises en attente restent rapprochables par leur parcours historique.
- La dernière étape exige la valeur des autres produits vendus ; Sobebra est calculé par différence. Un seul débit de marchandise par gérant et date est enregistré, sans nouvelle recette et sans attendre l’approbation d’un dépôt.
- Les nouvelles retenues de paie excluent les dettes clients. Les anciennes périodes et leurs bulletins ne sont pas réécrits. Le suivi des clients reste lié à la serveuse ayant vendu.
- Fiche journalière PDF compacte et rapports complets contenant aussi les repos et les absences.
- Complément unique des quantités de produits après le point, sans modifier les encaissements ni les métadonnées de la clôture.
- Dépôts et comptages en valeur possibles après le point ; l’argent peut ainsi être déposé une fois qu’il a été reçu.
- Permissions, contrôle des rôles, demandes idempotentes, audit et coûts d’achat réservés à l’administrateur.
- À partir de 021 : journal « Corrections · 5 h », modification et suppression des opérations dans les 5 heures suivant leur première confirmation par le serveur. L’échéance ne se réinitialise pas ; les rôles, versions et dépendances sont contrôlés en transaction. Les corrections nécessitent Internet et une file synchronisée.
- Les originaux, motifs et anciennes valeurs sont conservés ; les bulletins remplacés restent consultables en archive. Les opérations antérieures à 021 ne reçoivent pas de nouveau délai. Les dossiers, tarifs, comptes et paramètres restent modifiables selon leurs droits habituels.
- À partir de 022 : les remises diminuent la réserve disponible sans déduire deux fois le total physique du bar. Les anciennes remises actives exigent un comptage réel de la réserve avant une nouvelle remise. Voir [le fonctionnement et la reprise des stocks](reserve-stock-release.md).
- À partir de 023 : l’administrateur dispose dans **Paramètres → Réinitialisation** d’un bouton pour vider la base (opérations, personnel, comptes non administrateur) en conservant les comptes administrateur et le catalogue, avec un stock remis à zéro.
- À partir de 024 : le point quotidien indique repos ou absence pour chaque serveuse, et le jour de repos habituel est bloquant (seul le statut « repos » y est accepté). Une libération en cours de journée demandée par un gérant attend l’approbation de l’administrateur ; une fois approuvée, la serveuse est retirée de l’effectif actif. L’heure de clôture fixe est supprimée des paramètres.

Les rapports PDF/Excel sont réalisés par l’application. Ils couvrent le jour, la semaine du lundi au dimanche ou le mois choisi, jusqu’à aujourd’hui pour une période en cours. Les rapports financiers sont filtrables par gérant et serveuse ; les quantités quotidiennes de produits concernent l’établissement entier.

Le fichier SQL est livré pour exécution par le propriétaire du projet. Sa génération et les tests locaux n’appliquent pas le schéma à Supabase distant. Si la base n’a pas encore reçu la migration, l’application signale la mise à jour nécessaire avant une nouvelle prise ou un tarif par lot.

## Vérification locale

```powershell
npm run build:sql
npm run test:sql
```

Les tests utilisent PostgreSQL embarqué (PGlite). Ils vérifient les mises à jour depuis plusieurs états de base, la répétition du fichier sans reconversion du stock, la conservation de l’historique, les prises répétées, les points avec plusieurs gérants, les crédits, les rejouements après perte de réponse et le complément des produits.

- À partir de 025 : casses et fuites déclarables avant validation du point, avec motif et source obligatoires (réserve = administrateur, comptoir = compte du gérant). Ni serveuse ni gérant débités ; la valeur de vente d'une perte au comptoir sort de la responsabilité du gérant, sans cash, Momo ni dette. Les pertes sont exclues des ventes, des manquants et du vendu déduit d'inventaire. Le stock s'affiche partout en disponible en réserve + confié au comptoir = total physique.
- À partir de 026 : cycle d'inventaire du comptoir. Le théorique Sobebra / autres produits est annoncé avant comptage (total du bar, réserve du promoteur, comptoir du gérant) ; il est déjà net des ventes des points validés, des manquants quotidiens déjà en dette et des casses/fuites déclarées. Seul le manquant nouveau, inexpliqué, sur le comptoir est imputé au gérant en dette tracée, reprise en retenue sur la fiche de paie rattachée lors de la validation ; la réserve n'est jamais imputée. Un surplus est signalé sans crédit d'argent. Le compté validé devient le nouveau stock témoin. Correction ou annulation dans les 5 heures avec motif et archive.
- À partir de 028 : boissons consignées déclarables dans le point de la journée (produit, quantité bornée par le comptoir disponible hors réserve, nom du client, serveuse, déjà payée ou à payer au retrait). Le stock physique total ne bouge pas à la consignation (bouteilles mises de côté, « dont consignées » dans l'affichage du stock) et baisse au retrait, avec mention « Retirée le … par l'intéressé, servie par [serveuse du retrait] », double retrait refusé et historique conservé. Déjà payée : l'argent entre dans le cash/Momo de la serveuse au point du jour et la valeur sort de la responsabilité du gérant dès la consignation (écriture dédiée sans cash, hors ventes) ; la validation du point ne la déduit pas une deuxième fois. À payer : la valeur reste sous la responsabilité du gérant jusqu'au retrait payé, dont l'argent entre dans le point du jour du retrait. Annulation uniquement en attente et à payer. Jamais une vente de produit, jamais un manquant. Inventaire : consignées présentes comptées et identifiées à part, retraits exclus du vendu déduit ; au comptoir en valeur, le pool déjà payé est hors responsabilité du gérant (à exclure du compté), le pool à payer y est encore (à inclure). Correction ou annulation dans les 5 heures avec motif et archive.
- À partir de 029 : approbation par l'administrateur, après constatation, des casses/fuites et des boissons consignées enregistrées par le gérant (statut en attente / approuvée / rejetée, qui a enregistré, qui a décidé, quand). Effets provisoires immédiats à l'enregistrement (stock, compte du gérant, argent du point), affichés « en attente d'approbation » ; approbation sans double effet ; rejet avec motif obligatoire et annulation propre des effets (stock restauré, écriture inverse au compte du gérant, historique conservé, hors totaux de pertes et vendu déduit). Retrait de consignation possible seulement après approbation ; rejet d'une consignation déjà payée refusé si le point du jour de l'argent est déjà validé (corriger d'abord le point). Les enregistrements de l'administrateur sont approuvés d'emblée, les anciens enregistrements restent approuvés.
