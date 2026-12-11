# Livraison — explications des blocages et corrections dans les cinq heures

L’utilisateur a demandé le déploiement de la version locale sur le projet Vercel **gestionbar**, relié au dépôt **EudesJohn/gestionbar**, branche de production **main**. Adresse du site : **https://gestionbar-amber.vercel.app**.

## Contenu de la version

- Les actions bloquées expliquent leurs causes et les étapes permettant de continuer. L’ouverture d’un écran préalable conserve le formulaire en cours.
- Le journal **Corrections · 5 h** permet les modifications et suppressions autorisées pendant les cinq heures suivant la première confirmation serveur, avec motif et historique. Les calculs liés sont reconstruits en transaction ; les bulletins remplacés restent archivés.
- Le manuel HTML/PDF décrit ces parcours. Ses 15 chapitres correspondent au contenu de référence de l’application.
- Le fichier unique `supabase/livraison_complete.sql` comprend les migrations 006 à 021. Il a été régénéré pour intégrer le contrôle qui évite de réinstaller la fonction de stock antérieure après activation de 021.
- L’initialisation de la démonstration active le journal après la création de l’historique fictif, ce qui évite les copies d’historique inutiles pendant son chargement.

## État de la base de production

Le contrôle authentifié du **11 décembre 2026 à 18:37 UTC** a confirmé les versions de sécurité et de calcul attendues ainsi que les migrations 019 et 020. La migration 021 n’est pas installée : `correctionVersion` est absente.

L’application conserve les parcours existants et affiche **Mise à jour des corrections attendue** dans le nouvel écran tant que 021 manque. Pour activer les corrections, le propriétaire du projet doit exécuter le fichier SQL complet selon [les instructions Supabase](EXECUTER_SQL.md). L’agent n’a appliqué aucune migration ni créé d’opération métier sur la base distante.

## Vérifications et publication

Les **199 tests métier et PostgreSQL, répartis dans 21 fichiers**, les **36 parcours navigateur**, les **13 parcours hors connexion**, ainsi que la compilation TypeScript, Vite et PWA ont réussi sur la version finale. Les parcours couvrent la conservation des brouillons pendant les corrections préalables, les droits des gérants, les champs obligatoires, les exports, les corrections et suppressions avec historique, le verrouillage après cinq heures sur téléphone et la synchronisation sans doublon. Les preuves de validation sont conservées dans `.local/corrections-validation.json`. Les références de publication et les contrôles du site seront conservés dans `.local/corrections-release.json`, `.local/corrections-verification.json` et `.local/corrections-supabase-verification.json`, exclues du dépôt public.

Le contrôle de publication des fichiers et de l’historique a examiné **212 fichiers et 486 objets historiques**, sans secret ni fichier privé détecté. Les contrôles de production sont limités à la connexion, à la consultation et aux exports.
