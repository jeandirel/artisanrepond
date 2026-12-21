# ArtisanRépond — mentions légales et confidentialité, prêtes à compléter

Préparé le 20 décembre 2026. À relire et compléter avant publication : ce sont des modèles de départ, pas un avis juridique. Ne publie pas les crochets `[…]` tels quels.

## Pourquoi maintenant

La page `index.html` à déposer sur Cloudflare ne contient ni mentions légales, ni e-mail de contact, ni page de confidentialité. Or Meta compare le site, l'avis de situation Sirene et les informations saisies lors de la vérification d'entreprise : le même nom légal, la même adresse et un moyen de contact doivent apparaître partout, sinon risque de rejet et de jours perdus. Ces deux pages se déposent sur Cloudflare en même temps que la page principale.

## Les 5 informations à remplir (depuis ton avis de situation Sirene)

1. `[NOM LÉGAL EXACT]` — tel qu'écrit sur Sirene (pour une micro-entreprise, souvent ton nom et prénom).
2. `[ADRESSE EXACTE]` — celle de l'entreprise sur Sirene.
3. `[SIRET]` — 14 chiffres.
4. `contact@artisanrepond.fr` — à créer en redirection gratuite dans Cloudflare (Email Routing) vers ta boîte habituelle, avant de lancer la vérification Meta.
5. `[TÉLÉPHONE DE CONTACT]` — facultatif sur le site, mais un moyen de contact rapide rassure Meta et les artisans.

Tu n'as pas besoin de m'envoyer ces informations : remplis-les directement dans les fichiers.

---

## Page 1 — Mentions légales (`mentions-legales.html`)

**Éditeur du site**
ArtisanRépond est édité par [NOM LÉGAL EXACT], entrepreneur individuel (micro-entreprise), [ADRESSE EXACTE], SIRET [SIRET].
E-mail : contact@artisanrepond.fr

**Directeur de la publication**
[NOM LÉGAL EXACT]

**Hébergement**
Le site artisanrepond.fr est hébergé par Cloudflare, Inc., 101 Townsend Street, San Francisco, CA 94107, États-Unis — cloudflare.com

**Activité**
ArtisanRépond est un service d'assistance à la prise de rendez-vous pour artisans, fonctionnant notamment via WhatsApp. Le service est en phase pilote. Les prix affichés sur le site sont en euros ; la TVA applicable est celle en vigueur pour l'éditeur (si franchise en base : « TVA non applicable, art. 293 B du CGI » — à confirmer selon ta situation).

**Propriété intellectuelle**
Les textes, visuels et éléments du site sont la propriété de l'éditeur, sauf mention contraire. Toute reproduction sans autorisation est interdite.

---

## Page 2 — Confidentialité (`confidentialite.html`)

**Quelles données sont traitées**
Quand un client contacte un artisan via ArtisanRépond sur WhatsApp, le service traite : son numéro de téléphone, le contenu de ses messages, l'adresse d'intervention, les photos qu'il envoie, le rendez-vous choisi et le statut de l'acompte. Ces données servent uniquement à transmettre la demande à l'artisan, bloquer le rendez-vous, envoyer les rappels et relancer les devis.

**Base et durée**
Les données sont conservées le temps nécessaire au traitement de la demande et à la relation avec l'artisan, puis anonymisées au plus tard après 24 mois. Le client peut demander l'effacement immédiat de ses données en envoyant le mot **SUPPRIMER** dans la conversation WhatsApp, ou en écrivant à contact@artisanrepond.fr.

**Sous-traitants**
Meta (WhatsApp) pour la messagerie, Stripe pour les paiements (les données de carte ne transitent jamais par ArtisanRépond), Cloudflare pour l'hébergement.

**Vos droits**
Conformément au RGPD, vous disposez d'un droit d'accès, de rectification, d'effacement, de limitation et d'opposition sur vos données. Pour l'exercer : contact@artisanrepond.fr. Vous pouvez aussi saisir la CNIL (cnil.fr).

---

## À ajouter dans le pied de page de `index.html`

Deux liens, à côté du copyright :

```html
<p><a href="/mentions-legales.html">Mentions légales</a> · <a href="/confidentialite.html">Confidentialité</a> · <a href="mailto:contact@artisanrepond.fr">contact@artisanrepond.fr</a></p>
```

## Ordre de déploiement qui évite un rejet Meta

1. Dépose sur Cloudflare Pages les 3 fichiers ensemble : `index.html`, `mentions-legales.html`, `confidentialite.html`.
2. Branche `artisanrepond.fr` et `www.artisanrepond.fr`, vérifie le HTTPS.
3. Active Cloudflare Email Routing : `contact@artisanrepond.fr` → ta boîte habituelle, puis envoie-toi un e-mail de test.
4. Seulement ensuite, crée le portefeuille Meta Business et lance la vérification, en recopiant nom et adresse **exactement** comme sur Sirene et sur tes mentions légales.

