// Tests locaux du parcours conversationnel avec webhook simulé.
// Aucun vrai compte Meta/Stripe : les envois WhatsApp et les checkouts Stripe
// sont remplacés par des doubles qui enregistrent les appels.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { MemoryStore } from "../src/store-memory.js";
import { ConversationService } from "../src/conversation.js";
import { createApp } from "../src/index.js";
import { sha256Hex, addDays, formatSlotFr, generateSlots } from "../src/utils.js";
import { verifyStripeSignature } from "../src/stripe.js";
import { verifyMetaSignature } from "../src/whatsapp.js";

function makeMocks() {
  const sent = [];
  const whatsapp = {
    configured: true,
    sent,
    async sendText(to, body) { sent.push({ kind: "text", to, body }); return {}; },
    async sendButtons(to, body, buttons) { sent.push({ kind: "buttons", to, body, buttons }); return {}; },
    async sendList(to, body, label, rows) { sent.push({ kind: "list", to, body, rows }); return {}; },
    async sendTemplate(to, name, params) { sent.push({ kind: "template", to, name, params }); return {}; },
  };
  const stripe = {
    configured: true,
    checkouts: [],
    async createDepositCheckout(args) {
      this.checkouts.push(args);
      return { id: "cs_test_deposit", url: "https://checkout.stripe.test/deposit" };
    },
    async createSubscriptionCheckout(args) {
      this.checkouts.push(args);
      return { id: "cs_test_sub", url: "https://checkout.stripe.test/sub" };
    },
  };
  return { whatsapp, stripe, sent };
}

async function setup() {
  const store = new MemoryStore();
  const { whatsapp, stripe, sent } = makeMocks();
  const env = { APP_BASE_URL: "https://api.artisanrepond.fr" };
  // Lundi 21 décembre 2026, 8h UTC (9h à Paris)
  const fixedNow = new Date("2026-12-21T08:00:00Z");
  const service = new ConversationService({ store, whatsapp, stripe, env, now: () => fixedNow });
  const artisan = await store.createArtisan({
    code: "DUPONT75",
    businessName: "Plomberie Dupont",
    trade: "plombier",
    phone: "33611111111",
    depositCents: 3000,
    plan: "essentiel",
    dashboardTokenHash: await sha256Hex("jeton-test"),
  });
  return { store, whatsapp, stripe, sent, service, artisan, env, fixedNow };
}

const msg = (text, extra = {}) => ({ from: "33622222222", type: "text", text, ...extra });

test("parcours complet : RDV code → qualification → créneau → acompte → confirmation", async () => {
  const { store, service, sent, stripe } = await setup();

  let r = await service.handleIncoming(msg("RDV DUPONT75"));
  assert.equal(r.action, "started");
  assert.match(sent.at(-1).body, /Plomberie Dupont/);
  assert.match(sent.at(-1).body, /SUPPRIMER/); // mention RGPD dès le départ

  r = await service.handleIncoming(msg("Fuite sous l'évier, l'eau coule partout"));
  assert.equal(r.action, "problem_saved");
  assert.equal(sent.at(-1).kind, "buttons");

  r = await service.handleIncoming(msg("", { interactiveId: "urgency:urgent" }));
  assert.equal(r.action, "urgency_saved");

  r = await service.handleIncoming(msg("12 rue des Lilas, 75011 Paris, code 1234"));
  assert.equal(r.action, "address_saved");

  r = await service.handleIncoming({ from: "33622222222", type: "image", mediaId: "media_123" });
  assert.equal(r.action, "photo_saved");
  assert.ok(r.slots.length >= 1);
  const slot = r.slots[0];

  r = await service.handleIncoming(msg("", { interactiveId: `slot:${slot}` }));
  assert.equal(r.action, "slot_saved");

  r = await service.handleIncoming(msg("Camille Martin"));
  assert.equal(r.action, "request_created");
  assert.equal(r.checkoutUrl, "https://checkout.stripe.test/deposit");
  assert.equal(stripe.checkouts[0].amountCents, 3000);

  // Le client reçoit le récap + lien d'acompte ; l'artisan est alerté.
  const clientMsgs = sent.filter((m) => m.to === "33622222222");
  assert.match(clientMsgs.at(-1).body, /acompte de 30/);
  assert.ok(sent.some((m) => m.to === "33611111111" && /Nouvelle demande/.test(m.body)));

  const request = await store.getRequest(r.requestId);
  assert.equal(request.status, "awaiting_deposit");
  assert.equal(request.photoMediaId, "media_123");

  // Webhook Stripe : acompte payé → rendez-vous confirmé + message client.
  const confirmed = await service.confirmDeposit(r.requestId);
  assert.equal(confirmed.appointment.status, "confirmed");
  assert.equal((await store.getRequest(r.requestId)).status, "confirmed");
  assert.match(sent.filter((m) => m.to === "33622222222").at(-1).body, /confirmé/);
});

test("code artisan inconnu : on explique le format, aucune demande créée", async () => {
  const { store, service, sent } = await setup();
  const r = await service.handleIncoming(msg("RDV INCONNU"));
  assert.equal(r.action, "awaiting_code");
  assert.equal(store.requests.length, 0);
  assert.match(sent.at(-1).body, /code de votre artisan/);
});

test("photo facultative : PASSER continue le parcours", async () => {
  const { service } = await setup();
  await service.handleIncoming(msg("RDV DUPONT75"));
  await service.handleIncoming(msg("Porte claquée"));
  await service.handleIncoming(msg("pas urgent"));
  await service.handleIncoming(msg("3 avenue Foch, 75016 Paris"));
  const r = await service.handleIncoming(msg("PASSER"));
  assert.equal(r.action, "photo_saved");
});

test("ANNULER et SUPPRIMER (RGPD)", async () => {
  const { store, service } = await setup();
  await service.handleIncoming(msg("RDV DUPONT75"));
  let r = await service.handleIncoming(msg("ANNULER"));
  assert.equal(r.action, "cancelled");
  assert.equal(await store.getSession("33622222222"), null);

  // Parcours complet puis suppression des données.
  await service.handleIncoming(msg("RDV DUPONT75"));
  await service.handleIncoming(msg("Fuite"));
  await service.handleIncoming(msg("", { interactiveId: "urgency:today" }));
  await service.handleIncoming(msg("12 rue des Lilas, 75011 Paris"));
  const photo = await service.handleIncoming(msg("PASSER"));
  await service.handleIncoming(msg("", { interactiveId: `slot:${photo.slots[0]}` }));
  const created = await service.handleIncoming(msg("Camille"));
  r = await service.handleIncoming(msg("SUPPRIMER"));
  assert.equal(r.action, "deleted");
  assert.equal(await store.getRequest(created.requestId), null);
  assert.equal(store.clients.length, 0);
  assert.equal(store.appointments.length, 0);
  assert.equal(store.quotes.length, 0);
  assert.ok(store.payments.every((payment) => payment.requestId === null && payment.stripeSessionId === null));
  assert.equal(store.messages.some((entry) => entry.phone === "33622222222"), false);
});

test("rappels anti no-show et relances de devis via le cron", async () => {
  const { store, service, sent, artisan, fixedNow } = await setup();
  const client = await store.getOrCreateClient(artisan.id, "33622222222", "Camille");
  const request = await store.createRequest({
    artisanId: artisan.id, clientId: client.id, problem: "Fuite",
    address: "12 rue des Lilas", status: "confirmed",
  });
  // RDV dans 20 h : rappel 24 h dû, pas encore le rappel 2 h.
  const appt = await store.createAppointment({
    artisanId: artisan.id, clientId: client.id, requestId: request.id,
    startsAt: new Date(fixedNow.getTime() + 20 * 3600_000).toISOString(),
    status: "confirmed",
  });
  const quote = await store.createQuote({
    artisanId: artisan.id, clientId: client.id, label: "Remplacement chauffe-eau",
    amountCents: 245000, nextFollowupAt: addDays(fixedNow, -1).toISOString(),
  });

  let res = await service.runScheduled(fixedNow);
  assert.equal(res.reminders24, 1);
  assert.equal(res.reminders2, 0);
  assert.equal(res.quoteFollowups, 1);
  assert.ok(sent.some((m) => /Rappel/.test(m.body || "")));
  assert.ok(sent.some((m) => /devis/.test(m.body || "")));
  assert.equal((await store.getQuote(quote.id)).followupCount, 1);

  // Deuxième passage : pas de doublon.
  res = await service.runScheduled(fixedNow);
  assert.equal(res.reminders24, 0);
  assert.equal(res.quoteFollowups, 0);

  // À 1 h du RDV : rappel 2 h.
  const later = new Date(new Date(appt.startsAt).getTime() - 3600_000);
  res = await service.runScheduled(later);
  assert.equal(res.reminders2, 1);
});

test("HTTP : vérification webhook Meta + message entrant simulé + dashboard protégé", async () => {
  const { store, whatsapp, stripe, env } = await setup();
  const metaSecret = "meta-webhook-test-secret";
  const app = createApp(
    { ...env, WHATSAPP_VERIFY_TOKEN: "secret-verify", META_APP_SECRET: metaSecret, ADMIN_TOKEN: "admin-test" },
    { store, whatsapp, stripe },
  );

  // Vérification Meta
  let res = await app.fetch(new Request(
    "https://api.artisanrepond.fr/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=secret-verify&hub.challenge=12345",
  ));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "12345");

  res = await app.fetch(new Request(
    "https://api.artisanrepond.fr/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=mauvais&hub.challenge=12345",
  ));
  assert.equal(res.status, 403);

  // Payload webhook Meta simulé
  const payload = {
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: "Camille" } }],
          messages: [{ from: "33622222222", type: "text", text: { body: "RDV DUPONT75" }, id: "wamid.1" }],
        },
      }],
    }],
  };
  const rawPayload = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", metaSecret).update(rawPayload).digest("hex")}`;
  res = await app.fetch(new Request("https://api.artisanrepond.fr/webhooks/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body: rawPayload,
  }));
  assert.equal(res.status, 200);
  assert.ok(whatsapp.sent.some((m) => /Plomberie Dupont/.test(m.body || "")));
  const sentCount = whatsapp.sent.length;
  res = await app.fetch(new Request("https://api.artisanrepond.fr/webhooks/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body: rawPayload,
  }));
  assert.equal(res.status, 200);
  assert.equal(whatsapp.sent.length, sentCount, "a repeated Meta message is ignored");
  res = await app.fetch(new Request("https://api.artisanrepond.fr/webhooks/whatsapp", {
    method: "POST", headers: { "content-type": "application/json" }, body: rawPayload,
  }));
  assert.equal(res.status, 401, "unsigned Meta payloads are rejected");

  // Dashboard : sans jeton = 401, avec jeton = données de l'artisan
  res = await app.fetch(new Request("https://api.artisanrepond.fr/api/dashboard"));
  assert.equal(res.status, 401);
  res = await app.fetch(new Request("https://api.artisanrepond.fr/api/dashboard", {
    headers: { authorization: "Bearer jeton-test" },
  }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.artisan.businessName, "Plomberie Dupont");

  // Admin : création d'un deuxième artisan (multi-artisans)
  res = await app.fetch(new Request("https://api.artisanrepond.fr/api/admin/artisans", {
    method: "POST",
    headers: { authorization: "Bearer admin-test", "content-type": "application/json" },
    body: JSON.stringify({
      code: "SERRURE92", businessName: "Serrurerie Martin", trade: "serrurier", phone: "33633333333",
    }),
  }));
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.ok(created.dashboardToken);
  assert.equal(store.artisans.length, 2);
});

test("créneaux affichés à l'heure de Paris en hiver et en été", () => {
  const winter = generateSlots(new Date("2026-01-12T07:00:00.000Z"), [], 1)[0];
  const summer = generateSlots(new Date("2026-07-14T06:00:00.000Z"), [], 1)[0];
  assert.equal(winter, "2026-01-12T08:00:00.000Z");
  assert.equal(summer, "2026-07-14T07:00:00.000Z");
  assert.match(formatSlotFr(winter), /09:00/);
  assert.match(formatSlotFr(summer), /09:00/);
});

test("un créneau actif ne peut être réservé qu'une fois", async () => {
  const store = new MemoryStore();
  const artisan = await store.createArtisan({ code: "TEST75", businessName: "Test", trade: "plombier", phone: "33600000000" });
  const client = await store.getOrCreateClient(artisan.id, "33611111111", "Client");
  const request = { artisanId: artisan.id, clientId: client.id, status: "awaiting_deposit" };
  const appointment = { artisanId: artisan.id, clientId: client.id, startsAt: "2026-07-14T07:00:00.000Z" };
  const results = await Promise.allSettled([
    store.createBooking(request, appointment),
    store.createBooking(request, appointment),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.code, "BOOKING_SLOT_TAKEN");
  assert.equal(store.requests.length, 1);
  assert.equal(store.appointments.length, 1);
});

test("la purge retire les clients inactifs anciens sans toucher aux dossiers récents", async () => {
  const store = new MemoryStore();
  const artisan = await store.createArtisan({ code: "PURGE75", businessName: "Test", trade: "plombier", phone: "33600000000" });
  const oldClient = await store.getOrCreateClient(artisan.id, "33611111111", "Ancien client");
  oldClient.createdAt = "2023-01-01T00:00:00.000Z";
  const oldRequest = await store.createRequest({
    artisanId: artisan.id, clientId: oldClient.id, status: "done", createdAt: "2023-01-02T00:00:00.000Z",
  });
  await store.createPayment({
    artisanId: artisan.id, requestId: oldRequest.id, kind: "deposit", amountCents: 3000, stripeSessionId: "cs_old",
  });
  const recentClient = await store.getOrCreateClient(artisan.id, "33622222222", "Client récent");
  recentClient.createdAt = "2023-01-01T00:00:00.000Z";
  await store.createRequest({
    artisanId: artisan.id, clientId: recentClient.id, status: "done", createdAt: "2025-06-01T00:00:00.000Z",
  });
  const removed = await store.purgeOldData("2025-01-01T00:00:00.000Z");
  assert.equal(removed, 1);
  assert.equal(await store.getClientById(oldClient.id), null);
  assert.ok(await store.getClientById(recentClient.id));
  assert.equal(await store.getRequest(oldRequest.id), null);
  assert.equal(store.payments[0].requestId, null);
  assert.equal(store.payments[0].stripeSessionId, null);
});

test("signature Stripe obligatoire, vérifiée et compatible avec plusieurs v1", async () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ id: "evt_test" });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  assert.equal(await verifyStripeSignature(body, `t=${timestamp},v0=ignored,v1=${"0".repeat(64)},v1=${signature}`, secret), true);
  assert.equal(await verifyStripeSignature(body, `t=${timestamp},v1=${signature}`, ""), false);
  assert.equal(await verifyStripeSignature(body, `t=${timestamp - 900},v1=${signature}`, secret), false);
});

test("signature Meta absente ou secret manquant refusés", async () => {
  const secret = "meta-test-secret";
  const body = "{\"event\":\"message\"}";
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(await verifyMetaSignature(body, signature, secret), true);
  assert.equal(await verifyMetaSignature(body, null, secret), false);
  assert.equal(await verifyMetaSignature(body, signature, ""), false);
});

test("webhook Stripe valide le paiement, ignore le doublon et libère un paiement expiré", async () => {
  const { store, service, whatsapp, stripe, artisan } = await setup();
  const client = await store.getOrCreateClient(artisan.id, "33622222222", "Camille");
  const request = await store.createRequest({
    artisanId: artisan.id, clientId: client.id, status: "awaiting_deposit", address: "12 rue des Lilas",
  });
  const appointment = await store.createAppointment({
    artisanId: artisan.id, clientId: client.id, requestId: request.id,
    startsAt: "2026-12-22T10:00:00.000Z", status: "tentative",
  });
  await store.createPayment({
    artisanId: artisan.id, requestId: request.id, kind: "deposit", amountCents: 3000,
    stripeSessionId: "cs_paid", currency: "eur",
  });
  const secret = "whsec_route_test";
  const app = createApp({ STRIPE_WEBHOOK_SECRET: secret }, { store, service, whatsapp, stripe });
  const postStripe = async (event) => {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    return app.fetch(new Request("https://api.artisanrepond.fr/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` },
      body,
    }));
  };
  const event = {
    id: "evt_paid_once", type: "checkout.session.completed",
    data: { object: {
      id: "cs_paid", mode: "payment", payment_status: "paid", amount_total: 3000, currency: "eur",
      payment_intent: "pi_test", metadata: { kind: "deposit", request_id: request.id, artisan_id: artisan.id },
    } },
  };
  assert.equal((await postStripe(event)).status, 200);
  assert.equal((await store.getRequest(request.id)).status, "confirmed");
  assert.equal((await store.getAppointmentByRequest(request.id)).status, "confirmed");
  assert.equal((await store.getPaymentByStripeSession("cs_paid")).status, "paid");
  const confirmations = whatsapp.sent.filter((message) => /Paiement reçu/.test(message.body || "")).length;
  assert.equal((await postStripe(event)).status, 200);
  assert.equal(whatsapp.sent.filter((message) => /Paiement reçu/.test(message.body || "")).length, confirmations);

  const mismatched = await store.createRequest({
    artisanId: artisan.id, clientId: client.id, status: "awaiting_deposit", address: "8 rue des Lilas",
  });
  await store.createPayment({
    artisanId: artisan.id, requestId: mismatched.id, kind: "deposit", amountCents: 3000,
    stripeSessionId: "cs_mismatched", currency: "eur",
  });
  await postStripe({
    id: "evt_wrong_amount", type: "checkout.session.completed",
    data: { object: {
      id: "cs_mismatched", mode: "payment", payment_status: "paid", amount_total: 2999, currency: "eur",
      metadata: { kind: "deposit", request_id: mismatched.id, artisan_id: artisan.id },
    } },
  });
  assert.equal((await store.getRequest(mismatched.id)).status, "awaiting_deposit");
  assert.equal((await store.getPaymentByStripeSession("cs_mismatched")).status, "pending");

  const abandoned = await store.createRequest({
    artisanId: artisan.id, clientId: client.id, status: "awaiting_deposit", address: "5 rue des Fleurs",
  });
  await store.createAppointment({
    artisanId: artisan.id, clientId: client.id, requestId: abandoned.id,
    startsAt: "2026-12-22T12:00:00.000Z", status: "tentative",
  });
  await store.createPayment({
    artisanId: artisan.id, requestId: abandoned.id, kind: "deposit", amountCents: 3000,
    stripeSessionId: "cs_expired", currency: "eur",
  });
  const expired = await postStripe({
    id: "evt_expired", type: "checkout.session.expired", data: { object: { id: "cs_expired" } },
  });
  assert.equal(expired.status, 200);
  assert.equal((await store.getRequest(abandoned.id)).status, "cancelled");
  assert.equal((await store.getAppointmentByRequest(abandoned.id)).status, "cancelled");
});

