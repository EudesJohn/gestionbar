# Correctifs issus des tests en conditions réelles

Les parcours navigateur sur le site publié ont révélé un blocage SQL lors de
l’annulation d’une fiche détaillée, des conflits avec la synchronisation et des
problèmes de consultation. Les correctifs concernent les points suivants.

- Une saisie attend la fin de l’actualisation en cours, y compris entre fenêtres.
  Les actions restent sérialisées et une demande n’est pas exécutée dans une
  session différente de celle qui l’a lancée.
- Les opérations refusées peuvent être réessayées après correction de leur
  cause. La demande et son identifiant restent identiques pour conserver la
  protection contre les doublons.
- Les noms de personnel et de produits sont contrôlés avant leur mise en
  attente. Les noms de produits sont nettoyés avant la recherche de doublons.
- Les inventaires et leurs boutons de correction respectent le filtre des
  produits. Les écrans étroits permettent le retour à la ligne des onglets et
  des longs noms de produits.
- Les punitions affichent le nom de leur auteur lorsqu’il est disponible dans
  les comptes autorisés. Un identifiant technique ne remplace plus ce nom.
- Le chargement du compte conserve un brouillon d’adresse e-mail. Le changement
  du nom d’un administrateur ajoute une trace avec l’auteur authentifié.
- Les graphiques ignorent un calcul de taille arrivé après leur fermeture.
- Les nouvelles remises au gérant conservent leurs tarifs et leur montant. Pour
  les anciennes remises, le total enregistré fait foi ; un détail de tarif non
  archivé n’est pas recalculé à partir des prix actuels.

## Installation sur une base existante

Après les migrations 001 à 012, exécuter
[le correctif 013](../supabase/migrations/202612080013_live_qa_corrections.sql)
dans Supabase SQL Editor avec le rôle `postgres`. Voir
[les instructions de mise à jour](EXECUTER_SQL.md).

Le correctif SQL retire l’ambiguïté entre les colonnes des dettes et les variables
de la fonction d’annulation. Il conserve les règles de clôture, de remboursement,
d’inventaire et de contrôle des droits. Il ne réécrit aucune opération existante.

Le déploiement de l’application ne lance pas cette migration sur Supabase.
L’annulation des fiches détaillées ne doit donc être considérée comme corrigée
sur le site réel qu’après installation du SQL et vérification du parcours.

## Vérifications

Les tests PostgreSQL couvrent la correction d’une fiche avec manquant et crédit,
la restauration du stock, les contre-écritures, la répétition de la même demande
et le refus après remboursement partiel. La livraison SQL est aussi exécutée
depuis plusieurs états du schéma, puis rejouée pour vérifier sa répétabilité.

Les tests navigateur couvrent notamment le clic de validation pendant une
actualisation, la reprise d’un refus avec la même demande, l’auteur d’une
proposition reçue en temps réel, le brouillon e-mail pendant le chargement, les
noms longs et la conservation d’un brouillon lors de la fermeture d’une aide.

Les tests locaux de navigateur et de coupure réseau utilisent des données de
démonstration ou un serveur de test. Ils complètent les vérifications sur le
site publié. Les dimensions de téléphone dans Chromium ne constituent pas un
essai sur appareil physique ou Safari/iOS.
