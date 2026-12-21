# Rapport d'audit — ArtisanRépond

## Périmètre

J'ai examiné l'archive fournie et le dépôt `jeandirel/artisanrepond`. Le dépôt GitHub était vide; l'archive contenait le Worker, le schéma D1, le tableau de bord, les tests, le site statique et les documents de préparation. Le contenu a été placé à la racine du dossier de travail.

L'architecture est celle d'un MVP : Cloudflare Workers sert les API et le tableau de bord; D1 stocke artisans, clients, demandes, rendez-vous, paiements, devis et sessions; Meta WhatsApp reçoit et envoie les messages; Stripe Checkout collecte les acomptes et abonnements. `site/index.html` est une vitrine autonome avec une démonstration et un formulaire pilote qui prépare un texte à copier.

## Résultat des vérifications

- État initial : les 6 tests existants réussissaient, mais ils ne détectaient pas l'acceptation d'un webhook Meta sans secret.
- État après corrections : `npm test` réussit avec **12 tests sur 12**.
- `node --check` réussit sur les fichiers JavaScript.
- Les migrations `0001` et `0002` s'exécutent sur une base SQLite locale.
- Aucun déploiement ni test réel Meta/Stripe n'a été exécuté.

## Corrections appliquées

1. **Webhooks** — Meta et Stripe refusent les signatures absentes, les secrets vides et les signatures invalides. La comparaison HMAC utilise une comparaison à temps constant. Les messages Meta et les événements Stripe sont mémorisés pour éviter les doubles traitements et permettre les reprises après erreur.
2. **Paiements Stripe** — un acompte n'est confirmé que si Checkout indique un paiement terminé et que la session, l'artisan, la demande, le montant et la devise correspondent à la ligne D1. Les paiements expirés ou refusés libèrent leur créneau. Les événements d'abonnement mis à jour, payés et échoués sont traités.
3. **Réservations** — la migration `0002_booking_and_webhook_safety.sql` impose l'unicité d'un créneau actif. La création de la demande et du rendez-vous est atomique dans D1. En cas de collision, le client reçoit une nouvelle liste de créneaux.
4. **Heure locale** — les créneaux sont calculés en heure de Paris, avec les changements été/hiver.
5. **Suppression et rétention** — `SUPPRIMER` retire localement le client, ses demandes, rendez-vous, devis, journaux de messages et références Stripe. Les montants et statuts de paiement restent détachés du client. Le cron supprime aussi les dossiers anciens quand il ne reste aucun dossier récent ou rendez-vous actif; les marqueurs de webhooks expirent après 90 jours.
6. **Entrées et tableau de bord** — les créations d'artisans et de devis reçoivent des validations de base, les demandes de devis sont limitées au même artisan, et le jeton du tableau de bord est retiré de l'URL après ouverture.

## Ce qui bloque encore un pilote en production

- `wrangler.toml` contient toujours `REMPLACER_PAR_ID_D1`. Il faut créer la base D1, appliquer les deux migrations sur Cloudflare et ajouter les secrets de production.
- Il faut un compte Meta Business vérifié, un numéro WhatsApp dédié, le secret d'application, le jeton permanent et l'approbation des modèles de messages.
- Il faut configurer les produits et prix Stripe, les coupons, les secrets et le webhook avec les événements listés dans `README.md`. Les paiements réels n'ont pas été testés.
- Les mentions légales restent des modèles avec identité, adresse, SIRET et coordonnées à compléter. Le contact e-mail n'est pas renseigné. La page de confidentialité ne doit pas être publiée avec son texte de contact provisoire.
- Le formulaire pilote du site ne transmet ni ne stocke de demande : il prépare un texte à copier. L'inscription artisan est également manuelle via l'API admin; il n'existe pas de parcours autonome d'inscription ou de connexion WhatsApp.
- Le dépôt GitHub était vide lors de l'audit. Le code ici est prêt pour revue, mais il n'y a pas encore de commit distant.
- Le pilote doit encore couvrir les parcours téléphone réels, la photo, les modèles Meta, les expirations Checkout, les rappels et la demande de suppression. Les remboursements restent manuels et il n'y a pas de synchronisation d'agenda ni de coupure automatique pour abonnement impayé.

## Ordre de finalisation

1. Compléter l'identité légale, l'adresse de contact et la décision sur la conservation des données de paiement.
2. Renseigner Cloudflare et D1; appliquer `npm run db:migrate:remote` puis déployer le Worker.
3. Brancher WhatsApp et Stripe en mode test, puis valider les parcours de bout en bout avec un artisan pilote.
4. Connecter le formulaire pilote et choisir le processus d'onboarding des artisans.
5. Après ces validations, publier le domaine et basculer les paiements en mode réel.

