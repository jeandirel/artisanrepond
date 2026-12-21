// Tableau de bord artisan : page unique servie par le Worker.
// Accès par jeton personnel (lien magique /dashboard?token=... ou saisie du jeton).
// Le jeton n'est jamais stocké en clair côté serveur (SHA-256 en base).
import { escapeHtml } from "./utils.js";

export function dashboardHtml() {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ArtisanRépond — Tableau de bord</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;margin:0;background:#f6f7f9;color:#16202a}
  header{background:#0e4d64;color:#fff;padding:16px 20px}
  header h1{margin:0;font-size:20px}
  main{max-width:960px;margin:0 auto;padding:20px}
  section{background:#fff;border-radius:12px;padding:16px;margin-bottom:16px;box-shadow:0 1px 4px rgba(0,0,0,.06)}
  h2{margin:0 0 12px;font-size:16px}
  .card{border:1px solid #e3e8ee;border-radius:10px;padding:12px;margin-bottom:10px}
  .muted{color:#66788a;font-size:13px}
  .badge{display:inline-block;padding:2px 8px;border-radius:999px;background:#e8f3f8;color:#0e4d64;font-size:12px;font-weight:600}
  button{background:#0e4d64;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer}
  button.secondary{background:#eef2f5;color:#16202a}
  input,select{padding:8px;border:1px solid #ccd6df;border-radius:8px;margin:2px}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
</style>
</head>
<body>
<header><h1>ArtisanRépond — votre tableau de bord</h1></header>
<main>
  <section id="login">
    <h2>Connexion</h2>
    <p class="muted">Collez le jeton d'accès reçu à l'inscription (il reste dans cet onglet uniquement).</p>
    <div class="row">
      <input id="token" type="password" placeholder="Jeton d'accès" size="40">
      <button onclick="login()">Ouvrir mon tableau de bord</button>
    </div>
    <p id="loginError" class="muted"></p>
  </section>
  <div id="app" hidden>
    <section><h2>Demandes reçues</h2><div id="requests"></div></section>
    <section><h2>Agenda</h2><div id="appointments"></div></section>
    <section><h2>Acomptes et paiements</h2><div id="payments"></div></section>
    <section>
      <h2>Devis et relances automatiques</h2>
      <div id="quotes"></div>
      <h3 style="font-size:14px">Nouveau devis à relancer</h3>
      <div class="row">
        <input id="qPhone" placeholder="Téléphone client (336...)">
        <input id="qName" placeholder="Nom du client">
        <input id="qLabel" placeholder="Libellé (ex. Remplacement chauffe-eau)">
        <input id="qAmount" type="number" step="0.01" placeholder="Montant €">
        <button onclick="createQuote()">Créer et programmer les relances</button>
      </div>
    </section>
    <section>
      <h2>Réglages</h2>
      <div class="row">
        <label>Acompte demandé (€) <input id="deposit" type="number" step="1" min="0"></label>
        <button onclick="saveSettings()">Enregistrer</button>
        <button class="secondary" onclick="subscribe('essentiel')">Abonnement Essentiel 59 €/mois</button>
        <button class="secondary" onclick="subscribe('pro')">Abonnement Pro 119 €/mois</button>
      </div>
      <p class="muted" id="settingsMsg"></p>
    </section>
  </div>
</main>
<script>
const queryToken = new URLSearchParams(location.search).get('token') || '';
if (queryToken) history.replaceState(null, '', location.pathname);
let token = sessionStorage.getItem('ar_token') || queryToken;
const eur = c => (c/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function api(path, opts={}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type':'application/json', authorization:'Bearer '+token, ...(opts.headers||{}) } });
  if (!res.ok) throw new Error((await res.json().catch(()=>({}))).error || res.status);
  return res.json();
}
async function login() {
  token = document.getElementById('token').value.trim() || token;
  try { await load(); sessionStorage.setItem('ar_token', token); }
  catch(e){ document.getElementById('loginError').textContent = 'Jeton invalide.'; }
}
async function load() {
  const data = await api('/api/dashboard');
  document.getElementById('login').hidden = true;
  document.getElementById('app').hidden = false;
  document.getElementById('deposit').value = data.artisan.depositCents/100;
  document.getElementById('requests').innerHTML = data.requests.map(r => \`
    <div class="card"><span class="badge">\${esc(r.status)}</span>
    <strong>\${esc(r.client?.name || 'Client')}</strong> — \${esc(r.client?.phone)}<br>
    \${esc(r.problem)} · urgence : \${esc(r.urgency)}<br>
    <span class="muted">\${esc(r.address)} · \${new Date(r.createdAt).toLocaleString('fr-FR')}</span>
    \${r.photoMediaId ? '<br><a href="#" onclick="photo(\\''+r.id+'\\');return false">Voir la photo du client</a>' : ''}
    <div class="row" style="margin-top:8px">
      <button class="secondary" onclick="setStatus('\\''+r.id+'\\'','done')">Marquer terminé</button>
      <button class="secondary" onclick="setStatus('\\''+r.id+'\\'','cancelled')">Annuler</button>
    </div></div>\`).join('') || '<p class="muted">Aucune demande pour le moment.</p>';
  document.getElementById('appointments').innerHTML = data.appointments.map(a => \`
    <div class="card"><span class="badge">\${esc(a.status)}</span>
    <strong>\${new Date(a.startsAt).toLocaleString('fr-FR',{timeZone:'Europe/Paris'})}</strong> —
    \${esc(a.client?.name || '')} · \${esc(a.request?.problem || '')}<br>
    <span class="muted">\${esc(a.request?.address || '')} · rappels 24h/2h : \${a.reminder24Sent?'envoyé':'en attente'} / \${a.reminder2Sent?'envoyé':'en attente'}</span></div>\`).join('') || '<p class="muted">Aucun rendez-vous.</p>';
  document.getElementById('payments').innerHTML = data.payments.map(p => \`
    <div class="card"><span class="badge">\${esc(p.status)}</span> \${esc(p.kind)} — <strong>\${eur(p.amountCents)}</strong>
    <span class="muted">\${new Date(p.createdAt).toLocaleString('fr-FR')}</span></div>\`).join('') || '<p class="muted">Aucun paiement.</p>';
  document.getElementById('quotes').innerHTML = data.quotes.map(q => \`
    <div class="card"><span class="badge">\${esc(q.status)}</span> <strong>\${esc(q.label)}</strong> — \${eur(q.amountCents)}<br>
    <span class="muted">\${esc(q.client?.name || '')} · relances envoyées : \${q.followupCount}/3</span>
    <div class="row" style="margin-top:8px">
      <button class="secondary" onclick="quoteStatus('\\''+q.id+'\\'','accepted')">Devis accepté</button>
      <button class="secondary" onclick="quoteStatus('\\''+q.id+'\\'','refused')">Devis refusé</button>
    </div></div>\`).join('') || '<p class="muted">Aucun devis suivi.</p>';
}
async function photo(id){
  const res = await fetch('/api/dashboard/requests/'+id+'/photo', { headers:{ authorization:'Bearer '+token } });
  if(!res.ok){ alert('Photo indisponible (lien Meta expiré).'); return; }
  const url = URL.createObjectURL(await res.blob());
  window.open(url, '_blank');
}
async function setStatus(id, status){ await api('/api/dashboard/requests/'+id, { method:'PATCH', body: JSON.stringify({status}) }); load(); }
async function quoteStatus(id, status){ await api('/api/dashboard/quotes/'+id, { method:'PATCH', body: JSON.stringify({status}) }); load(); }
async function createQuote(){
  await api('/api/dashboard/quotes', { method:'POST', body: JSON.stringify({
    clientPhone: document.getElementById('qPhone').value,
    clientName: document.getElementById('qName').value,
    label: document.getElementById('qLabel').value,
    amountCents: Math.round(parseFloat(document.getElementById('qAmount').value)*100),
  })});
  load();
}
async function saveSettings(){
  await api('/api/dashboard/settings', { method:'PATCH', body: JSON.stringify({
    depositCents: Math.round(parseFloat(document.getElementById('deposit').value)*100),
  })});
  document.getElementById('settingsMsg').textContent = 'Réglages enregistrés.';
}
async function subscribe(plan){
  const { url } = await api('/api/dashboard/subscribe', { method:'POST', body: JSON.stringify({plan}) });
  location.href = url;
}
if (token) { document.getElementById('token').value = token; login(); }
</script>
</body>
</html>`;
}

export function privacyHtml(contactEmail = "") {
  const contact = contactEmail
    ? `<a href="mailto:${escapeHtml(contactEmail)}">${escapeHtml(contactEmail)}</a>`
    : "adresse de contact à configurer avant la mise en production";
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ArtisanRépond — Confidentialité</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.6}</style>
</head><body>
<h1>Politique de confidentialité — ArtisanRépond</h1>
<p>ArtisanRépond aide les artisans à recevoir et organiser les demandes de leurs clients via WhatsApp.</p>
<h2>Données collectées</h2>
<p>Numéro de téléphone WhatsApp, nom, description du problème, adresse d'intervention et photo éventuelle, uniquement pour organiser le rendez-vous avec l'artisan que vous avez choisi.</p>
<h2>Utilisation des données</h2>
<p>Les données servent à transmettre votre demande à l'artisan choisi, organiser le rendez-vous, traiter son acompte et envoyer les confirmations ou rappels associés. Aucun message marketing n'est envoyé.</p>
<h2>Conservation</h2>
<p>Les demandes sans activité récente sont supprimées après 24 mois. Les journaux de messages anciens, les sessions inactives et les identifiants de webhooks expirés sont purgés automatiquement.</p>
<h2>Vos droits</h2>
<p>Écrivez <strong>SUPPRIMER</strong> dans la conversation WhatsApp pour supprimer les données directement associées à votre demande dans ArtisanRépond. Les montants et statuts de paiement peuvent rester dans nos écritures sans lien client; Stripe peut conserver des données de paiement sous ses propres règles. Pour une demande d'accès ou de rectification, contactez l'artisan concerné ou l'éditeur du service à ${contact}.</p>
<h2>Sous-traitants</h2>
<p>Meta (WhatsApp), Stripe (paiements), Cloudflare (hébergement). Les données ne sont jamais vendues.</p>
</body></html>`;
}

