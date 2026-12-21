# ArtisanRépond — MVP de production

Assistant WhatsApp pour artisans d'urgence (plombiers, serruriers, électriciens).
Un **numéro WhatsApp central unique** pour tous les artisans : le client démarre
par « RDV [code artisan] » (lien `wa.me` prérempli sur la fiche Google, le site
ou la vitrine de l'artisan) et la demande est routée vers le bon artisan.

Parcours client : problème → urgence → adresse → photo (optionnelle) →
créneau → nom → **acompte Stripe** → confirmation WhatsApp. Ensuite :
**rappels anti no-show** (24 h et 2 h avant) et **relances de devis**
automatiques (J+3, J+6, J+9). L'artisan suit tout dans un tableau de bord
protégé par jeton.

## Architecture (gratuite au démarrage)

| Brique | Service | Rôle |
|---|---|---|
| Backend + webhook WhatsApp + dashboard | Cloudflare Workers | `src/index.js` |
| Base de données | Cloudflare D1 (SQLite) | `migrations/0001_init.sql` |
| Messagerie | WhatsApp Business Platform (Meta) | `src/whatsapp.js` |
| Paiements | Stripe Checkout | `src/stripe.js` |
| Page de présentation | Cloudflare Pages sur `artisanrepond.fr` | déjà préparée séparément |
| Service | Worker sur `api.artisanrepond.fr` + `app.artisanrepond.fr` | routes dans `wrangler.toml` |

Tarifs : pilote **49 € le 1er mois** (coupon Stripe), puis **59 €/mois**
(Essentiel) ou **119 €/mois** (Pro).

## Ce que Jean doit faire avant de brancher (incompressible)

1. **Statut d'entreprise** : SIRET (auto-entrepreneur suffit pour démarrer).
   Indispensable pour Stripe en mode réel et pour la vérification Meta.
   Délai : immatriculation en ligne, de quelques jours à ~2 semaines pour
   recevoir le SIRET.
2. **Numéro WhatsApp dédié** : un numéro qui n'est **pas** déjà enregistré
   sur l'application WhatsApp (personnelle ou Business). Une eSIM/SIM prépayée
   ou un numéro virtuel capable de recevoir un code SMS ou un appel vocal.
   Ne jamais utiliser son numéro personnel : une fois sur la plateforme API,
   il ne peut plus servir dans l'application WhatsApp classique.
3. **Vérification d'entreprise Meta** : documents (SIRET/Kbis, justificatif),
   site web `artisanrepond.fr` en ligne avec mentions légales. Délai
   habituel : de quelques heures à plusieurs jours, parfois plus si Meta
   demande des pièces complémentaires. Sans vérification, les limites
   d'envoi restent très basses (palier de démarrage).
4. **Nom d'affichage WhatsApp** (« ArtisanRépond ») : validation Meta,
   quelques heures à quelques jours.
5. **Modèles de messages (templates)** : approbation Meta, en général de
   quelques minutes à 24–48 h par modèle. Obligatoires pour écrire hors de
   la fenêtre de conversation de 24 h (rappels, relances, alertes artisan).
6. **Compte Stripe activé** : identité + SIRET + IBAN. Activation souvent
   rapide, premier versement avec délai Stripe standard.

Aucun compte n'est créé par ce code, aucun secret n'est en dur : tout se
renseigne par variables d'environnement (voir `.env.example`).

## Déploiement pas à pas

### 1. Cloudflare + domaine

1. Créer un compte Cloudflare gratuit, ajouter le site `artisanrepond.fr`
   (plan Free). Cloudflare affiche deux *nameservers*.
2. Chez **Hostinger** (registrar du domaine) : remplacer les nameservers du
   domaine par ceux de Cloudflare. Propagation : de quelques minutes à 24 h.
   Le domaine reste acheté chez Hostinger, seul le DNS déménage.
3. Déployer la page de présentation sur Cloudflare Pages (apex
   `artisanrepond.fr`), comme déjà préparé.
4. Installer les outils et se connecter :
   ```bash
   npm install
   npx wrangler login
   ```
5. Créer la base D1 et noter l'identifiant retourné :
   ```bash
   npx wrangler d1 create artisanrepond
   ```
   Reporter cet identifiant dans `wrangler.toml` (`database_id`), puis :
   ```bash
   npm run db:migrate:remote
   ```
6. Décommenter les `routes` dans `wrangler.toml` (api. et app.), puis
   déployer une première fois pour obtenir l'URL du Worker :
   ```bash
   npm run deploy
   ```

### 2. Meta / WhatsApp Business Platform

1. Sur [developers.facebook.com](https://developers.facebook.com) : créer
   une app de type *Business*, ajouter le produit **WhatsApp**.
2. Lier/créer le compte WhatsApp Business, ajouter le **numéro dédié**,
   valider par code SMS/appel, demander le nom d'affichage « ArtisanRépond ».
3. Lancer la **vérification d'entreprise** dans le Business Manager
   (SIRET + documents) dès que possible : c'est le délai le plus long.
4. Créer un **utilisateur système** (Business Settings > System Users) avec
   accès à l'app et au compte WhatsApp, générer un **jeton permanent**
   avec les permissions `whatsapp_business_messaging` et
   `whatsapp_business_management`. C'est `WHATSAPP_TOKEN`.
   Noter aussi l'**ID du numéro** (`WHATSAPP_PHONE_NUMBER_ID`) dans
   WhatsApp > API Setup, et le **secret de l'app** (`META_APP_SECRET`).
5. Configurer le webhook (WhatsApp > Configuration) :
   - URL de rappel : `https://api.artisanrepond.fr/webhooks/whatsapp`
   - Jeton de vérification : la valeur choisie pour `WHATSAPP_VERIFY_TOKEN`
   - S'abonner au champ **messages**.
6. Créer les modèles de messages (catégorie *Utilitaire*, langue `fr`) :
   - `rappel_rdv_24h` : « Bonjour {{1}}, rappel : votre rendez-vous avec
     {{2}} est prévu le {{3}}. Merci de confirmer votre présence en
     répondant à ce message. »
   - `rappel_rdv_2h` : même texte.
   - `relance_devis` : « Bonjour {{1}}, c'est {{2}}. Avez-vous eu le temps
     de regarder le devis « {{3}} » ({{4}}) ? Répondez ici pour le valider
     ou poser vos questions. »
   - `alerte_nouvelle_demande` : « Nouvelle demande ArtisanRépond : {{1}} —
     {{2}}, rendez-vous le {{3}}. Détail dans votre tableau de bord. »

### 3. Stripe

1. Créer/activer le compte Stripe (SIRET, IBAN).
2. Créer deux produits d'abonnement : **Essentiel 59 €/mois** et
   **Pro 119 €/mois**. Noter les `price_...`.
3. Créer deux coupons « pilote premier mois à 49 € », durée *once* :
   remise de **10 €** (Essentiel) et de **70 €** (Pro). Noter leurs codes.
4. Créer un endpoint webhook : `https://api.artisanrepond.fr/webhooks/stripe`
   avec les événements `checkout.session.completed`,
   `checkout.session.expired`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `invoice.payment_succeeded`,
   `invoice.payment_failed`, `customer.subscription.updated` et
   `customer.subscription.deleted`.
   Noter le secret `whsec_...`.
5. Tester d'abord en mode test (`sk_test_...`, carte 4242 4242 4242 4242),
   puis basculer en clés live.

### 4. Secrets et variables du Worker

```bash
npx wrangler secret put WHATSAPP_TOKEN
npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID
npx wrangler secret put WHATSAPP_VERIFY_TOKEN
npx wrangler secret put META_APP_SECRET
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put ADMIN_TOKEN        # chaîne longue inventée par Jean
```

Variables non secrètes dans `wrangler.toml` (`[vars]`) : `APP_BASE_URL`,
`CONTACT_EMAIL`, `WHATSAPP_PUBLIC_NUMBER`, `STRIPE_PRICE_ESSENTIEL`, `STRIPE_PRICE_PRO`,
`STRIPE_COUPON_PILOT_ESSENTIEL`, `STRIPE_COUPON_PILOT_PRO`, noms des
templates. Voir `.env.example` pour la liste complète.

Redéployer après tout changement : `npm run deploy`.

### 5. Créer le premier artisan (onboarding)

```bash
curl -X POST https://api.artisanrepond.fr/api/admin/artisans \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "code": "DUPONT75",
    "businessName": "Plomberie Dupont",
    "trade": "plombier",
    "phone": "33611111111",
    "depositCents": 3000,
    "plan": "essentiel"
  }'
```

La réponse contient le **jeton du tableau de bord** (affiché une seule fois,
à transmettre à l'artisan) et le **lien WhatsApp prérempli** à mettre sur sa
fiche Google / son site / sa vitrine :
`https://wa.me/<numéro central>?text=RDV%20DUPONT75`.
Tableau de bord : `https://app.artisanrepond.fr/dashboard?token=<jeton>`.
Le navigateur retire le jeton de l'URL à l'ouverture et le garde uniquement
dans le stockage de session de l'onglet.

### 6. Tests avant ouverture

- [ ] `npm test` : parcours conversationnel complet en local (webhook simulé).
- [ ] Envoyer « RDV [code] » depuis un vrai téléphone au numéro central :
      parcours complet jusqu'au lien d'acompte.
- [ ] Payer l'acompte en mode test Stripe : confirmation WhatsApp reçue,
      rendez-vous « confirmed » au tableau de bord.
- [ ] Vérifier l'alerte artisan et l'affichage de la photo client.
- [ ] Créer un devis au tableau de bord, vérifier la relance (avancer
      `next_followup_at` en base pour tester sans attendre 3 jours).
- [ ] Écrire SUPPRIMER : données effacées.
- [ ] Basculer Stripe en live, refaire un paiement réel de 1 € d'acompte
      test puis le rembourser depuis Stripe.

## Développement local

```bash
npm install
cp .env.example .dev.vars   # remplir avec des clés de TEST uniquement
npm run db:migrate:local
npm run dev                  # wrangler dev
npm test                     # tests du parcours, sans aucun compte externe
```

Les webhooks Meta et Stripe refusent les signatures absentes ou invalides.
Les identifiants de message et d'événement sont gardés 90 jours pour ignorer
les renvois, et les créneaux actifs ont une contrainte unique D1. Appliquer
toutes les migrations après chaque nouveau déploiement.

## RGPD (minimum intégré)

- Consentement : le client initie la conversation ; le premier message du
  service explique l'usage des données et renvoie vers `/privacy`.
- Suppression : commande **SUPPRIMER** dans WhatsApp supprime le client, ses
  demandes, rendez-vous, devis, journaux de messages et secrets de paiement
  associés. Les lignes de paiement restent avec leur montant et leur statut,
  détachées du client; définir la durée de conservation comptable avant le pilote.
- Conservation : suppression automatique des clients et demandes anciens,
  quand aucune demande, aucun devis ou rendez-vous actif ne reste associé;
  purge des anciens journaux de messages, sessions et événements (cron horaire).
- Sous-traitants à mentionner dans les mentions légales : Meta (WhatsApp),
  Stripe (paiement), Cloudflare (hébergement), Hostinger (domaine).
- À faire par Jean : mentions légales complètes sur artisanrepond.fr,
  registre des traitements simplifié, et accord de sous-traitance type à
  faire signer aux artisans pilotes (ils restent responsables de leurs
  clients, ArtisanRépond est sous-traitant).

## Limites connues de la V1 (assumées)

- Créneaux fixes (9 h, 11 h, 14 h, 16 h, heure locale de Paris et changements
  d'heure été/hiver pris en compte, hors dimanche), pas de
  synchronisation Google Agenda ni d'horaires par artisan.
- Photo client récupérée via l'API Meta à la demande (lien temporaire) :
  pas de stockage durable (ajouter R2 en V2 si besoin).
- Alertes artisan et rappels hors fenêtre de 24 h : templates Meta requis,
  sinon envoi en texte libre qui peut être rejeté par Meta.
- Remboursement d'acompte et gestion des no-shows : manuels via Stripe et
  le tableau de bord.
- Abonnement impayé : statut suivi (`past_due`/`cancelled`) mais pas de
  coupure automatique du service en V1.
- Un seul numéro central : si le volume explose, passer à un numéro par
  artisan (ou par métier) pour les limites d'envoi Meta.

## Coûts au démarrage

Cloudflare Workers + D1 : offre gratuite largement suffisante pour les
premiers dizaines d'artisans. WhatsApp : messages de service/utilitaires
facturés par Meta au message (de l'ordre de 2–3 centimes en France au-delà
des quotas gratuits, à vérifier sur la grille Meta en vigueur). Stripe :
commission par transaction sur les acomptes et abonnements. Domaine :
déjà acheté chez Hostinger.

