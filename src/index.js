// ArtisanRépond — Worker Cloudflare de production.
// Routes :
//   GET  /health
//   GET  /privacy                     politique de confidentialité (RGPD)
//   GET  /dashboard                   tableau de bord artisan (jeton)
//   GET  /api/dashboard               données du tableau de bord (Bearer jeton artisan)
//   PATCH /api/dashboard/requests/:id, /quotes/:id, /settings
//   POST /api/dashboard/quotes        créer un devis à relancer
//   POST /api/dashboard/subscribe     checkout abonnement Stripe (59 €/119 €)
//   GET  /api/dashboard/requests/:id/photo   photo client (proxy média Meta)
//   POST /api/admin/artisans          créer un artisan (Bearer ADMIN_TOKEN)
//   GET  /webhooks/whatsapp           vérification Meta
//   POST /webhooks/whatsapp           messages entrants
//   POST /webhooks/stripe             confirmations de paiement
// Cron horaire : rappels RDV, relances devis, rétention RGPD.
import { D1Store } from "./store-d1.js";
import { WhatsAppClient, parseWhatsAppWebhook, verifyMetaSignature } from "./whatsapp.js";
import { StripeClient, verifyStripeSignature } from "./stripe.js";
import { ConversationService } from "./conversation.js";
import { dashboardHtml, privacyHtml } from "./dashboard.js";
import { json, sha256Hex, timingSafeEqual, addDays, nowIso, normalizePhone, uid } from "./utils.js";

export function createApp(env, overrides = {}) {
  const store = overrides.store || new D1Store(env.DB);
  const whatsapp = overrides.whatsapp || new WhatsAppClient(env);
  const stripe = overrides.stripe || new StripeClient(env);
  const service =
    overrides.service || new ConversationService({ store, whatsapp, stripe, env });

  async function artisanFromRequest(request) {
    const auth = request.headers.get("authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token) return null;
    return store.getArtisanByDashboardTokenHash(await sha256Hex(token));
  }

  async function handleStripeEvent(event) {
    const obj = event.data?.object || {};
    if (["checkout.session.expired", "checkout.session.async_payment_failed"].includes(event.type)) {
      const payment = await store.getPaymentByStripeSession(obj.id);
      if (payment?.status === "pending") {
        await store.updatePayment(payment.id, { status: "failed" });
        if (payment.requestId) {
          const request = await store.getRequest(payment.requestId);
          if (request?.status === "awaiting_deposit") {
            await store.updateRequest(request.id, { status: "cancelled" });
            const appointment = await store.getAppointmentByRequest(request.id);
            if (appointment) await store.updateAppointment(appointment.id, { status: "cancelled" });
          }
        }
      }
    }
    if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
      const meta = obj.metadata || {};
      if (
        meta.kind === "deposit" && meta.request_id && obj.mode === "payment" &&
        obj.payment_status === "paid"
      ) {
        const payment = await store.getPaymentByStripeSession(obj.id);
        if (
          payment && payment.kind === "deposit" && payment.requestId === meta.request_id &&
          payment.artisanId === meta.artisan_id && payment.amountCents === obj.amount_total &&
          String(obj.currency).toLowerCase() === payment.currency
        ) {
          await store.updatePayment(payment.id, {
            status: "paid",
            paidAt: nowIso(),
            stripePaymentIntentId: obj.payment_intent || null,
          });
          await service.confirmDeposit(meta.request_id);
        }
      }
      if (
        meta.kind === "subscription" && meta.artisan_id && obj.mode === "subscription" &&
        ["paid", "no_payment_required"].includes(obj.payment_status) && obj.subscription
      ) {
        await store.updateArtisan(meta.artisan_id, {
          subscriptionStatus: "active",
          plan: meta.plan === "pro" ? "pro" : "essentiel",
          stripeCustomerId: obj.customer || null,
          stripeSubscriptionId: obj.subscription || null,
        });
      }
    }
    if (["invoice.payment_succeeded", "invoice.payment_failed"].includes(event.type)) {
      const artisanId =
        obj.subscription_details?.metadata?.artisan_id ||
        obj.parent?.subscription_details?.metadata?.artisan_id;
      if (event.type === "invoice.payment_succeeded" && artisanId) {
        await store.updateArtisan(artisanId, { subscriptionStatus: "active" });
      }
      if (event.type === "invoice.payment_failed" && artisanId) {
        await store.updateArtisan(artisanId, { subscriptionStatus: "past_due" });
      }
    }
    if (event.type === "customer.subscription.updated") {
      const artisanId = obj.metadata?.artisan_id;
      const status = {
        active: "active",
        trialing: "trial",
        past_due: "past_due",
        unpaid: "past_due",
        canceled: "cancelled",
        incomplete_expired: "cancelled",
      }[obj.status];
      if (artisanId && status) {
        await store.updateArtisan(artisanId, {
          subscriptionStatus: status,
          stripeSubscriptionId: obj.id || null,
          stripeCustomerId: obj.customer || null,
        });
      }
    }
    if (event.type === "customer.subscription.deleted") {
      const artisanId = obj.metadata?.artisan_id;
      if (artisanId) await store.updateArtisan(artisanId, { subscriptionStatus: "cancelled" });
    }
    return { received: true };
  }

  async function fetchHandler(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/health") return json({ ok: true, service: "artisanrepond" });
      if (path === "/privacy") {
        return new Response(privacyHtml(env.CONTACT_EMAIL || ""), { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (path === "/dashboard" || path === "/") {
        return new Response(dashboardHtml(), { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (path === "/paiement-ok" || path === "/paiement-annule") {
        const ok = path === "/paiement-ok";
        return new Response(
          `<!doctype html><html lang="fr"><meta charset="utf-8"><body style="font-family:system-ui;text-align:center;padding:60px 20px"><h1>${ok ? "Paiement reçu ✅" : "Paiement annulé"}</h1><p>${ok ? "Votre rendez-vous est confirmé, vous allez recevoir la confirmation sur WhatsApp." : "Aucun montant n'a été débité. Reprenez la conversation WhatsApp pour réessayer."}</p></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }

      // --- Webhook WhatsApp ---
      if (path === "/webhooks/whatsapp" && request.method === "GET") {
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");
        if (mode === "subscribe" && token && timingSafeEqual(token, env.WHATSAPP_VERIFY_TOKEN || "")) {
          return new Response(challenge, { status: 200 });
        }
        return new Response("Forbidden", { status: 403 });
      }
      if (path === "/webhooks/whatsapp" && request.method === "POST") {
        const raw = await request.text();
        const valid = await verifyMetaSignature(
          raw,
          request.headers.get("x-hub-signature-256"),
          env.META_APP_SECRET,
        );
        if (!valid) return new Response("Invalid signature", { status: 401 });
        const payload = JSON.parse(raw || "{}");
        for (const msg of parseWhatsAppWebhook(payload)) {
          const eventId = msg.messageId;
          if (eventId && !(await store.claimWebhookEvent("whatsapp", eventId))) continue;
          try {
            await service.handleIncoming(msg);
            if (eventId) await store.completeWebhookEvent("whatsapp", eventId);
          } catch (err) {
            console.error("WhatsApp message handling failed", err);
            if (eventId) await store.releaseWebhookEvent("whatsapp", eventId);
            return json({ error: "Message temporairement indisponible" }, 500);
          }
        }
        return json({ ok: true });
      }

      // --- Webhook Stripe ---
      if (path === "/webhooks/stripe" && request.method === "POST") {
        const raw = await request.text();
        const valid = await verifyStripeSignature(
          raw,
          request.headers.get("stripe-signature"),
          env.STRIPE_WEBHOOK_SECRET,
        );
        if (!valid) return new Response("Invalid signature", { status: 400 });
        const event = JSON.parse(raw);
        if (!event.id || !event.type) return json({ error: "Événement Stripe invalide" }, 400);
        if (!(await store.claimWebhookEvent("stripe", event.id))) {
          return json({ received: true, duplicate: true });
        }
        try {
          await handleStripeEvent(event);
          await store.completeWebhookEvent("stripe", event.id);
        } catch (err) {
          await store.releaseWebhookEvent("stripe", event.id);
          throw err;
        }
        return json({ received: true });
      }

      // --- Admin : création d'artisan ---
      if (path === "/api/admin/artisans" && request.method === "POST") {
        const auth = request.headers.get("authorization") || "";
        if (!env.ADMIN_TOKEN || !timingSafeEqual(auth, `Bearer ${env.ADMIN_TOKEN}`)) {
          return json({ error: "Non autorisé" }, 401);
        }
        const body = await request.json();
        const required = ["code", "businessName", "trade", "phone"];
        for (const field of required) {
          if (!body[field]) return json({ error: `Champ manquant : ${field}` }, 400);
        }
        const code = String(body.code).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
        const businessName = String(body.businessName).trim();
        const trade = String(body.trade).trim();
        const phone = normalizePhone(body.phone);
        const depositCents = body.depositCents ?? 3000;
        const plan = body.plan ?? "essentiel";
        if (!/^[A-Z0-9-]{3,20}$/.test(code)) return json({ error: "Code artisan invalide" }, 400);
        if (businessName.length > 120 || trade.length > 60 || phone.length < 8 || phone.length > 15) {
          return json({ error: "Nom, métier ou téléphone invalide" }, 400);
        }
        if (!Number.isInteger(depositCents) || depositCents < 0 || depositCents > 100_000_000) {
          return json({ error: "Montant d'acompte invalide" }, 400);
        }
        if (!["essentiel", "pro"].includes(plan)) return json({ error: "Formule invalide" }, 400);
        if (body.email && (String(body.email).length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email)))) {
          return json({ error: "Adresse e-mail invalide" }, 400);
        }
        if (await store.getArtisanByCode(code)) return json({ error: "Ce code artisan existe déjà" }, 409);
        const dashboardToken = uid("tok") + uid("");
        const artisan = await store.createArtisan({
          code,
          businessName,
          trade,
          ownerName: body.ownerName || null,
          phone,
          email: body.email || null,
          city: body.city || null,
          depositCents,
          plan,
          dashboardTokenHash: await sha256Hex(dashboardToken),
        });
        return json(
          {
            artisan: { id: artisan.id, code: artisan.code, businessName: artisan.businessName },
            dashboardToken, // affiché une seule fois : à transmettre à l'artisan
            whatsappLink: env.WHATSAPP_PUBLIC_NUMBER
              ? `https://wa.me/${env.WHATSAPP_PUBLIC_NUMBER}?text=${encodeURIComponent(`RDV ${artisan.code}`)}`
              : null,
          },
          201,
        );
      }

      // --- Tableau de bord artisan ---
      if (path.startsWith("/api/dashboard")) {
        const artisan = await artisanFromRequest(request);
        if (!artisan) return json({ error: "Jeton invalide" }, 401);

        if (path === "/api/dashboard" && request.method === "GET") {
          const [requests, appointments, payments, quotes] = await Promise.all([
            store.listRequests(artisan.id),
            store.listAppointments(artisan.id),
            store.listPayments(artisan.id),
            store.listQuotes(artisan.id),
          ]);
          return json({
            artisan: {
              id: artisan.id, code: artisan.code, businessName: artisan.businessName,
              trade: artisan.trade, depositCents: artisan.depositCents,
              plan: artisan.plan, subscriptionStatus: artisan.subscriptionStatus,
            },
            requests, appointments, payments, quotes,
          });
        }

        const reqMatch = path.match(/^\/api\/dashboard\/requests\/([^/]+)$/);
        if (reqMatch && request.method === "PATCH") {
          const req = await store.getRequest(reqMatch[1]);
          if (!req || req.artisanId !== artisan.id) return json({ error: "Introuvable" }, 404);
          const { status } = await request.json();
          if (!["confirmed", "done", "cancelled"].includes(status)) {
            return json({ error: "Statut invalide" }, 400);
          }
          await store.updateRequest(req.id, { status });
          const appt = await store.getAppointmentByRequest(req.id);
          if (appt) {
            await store.updateAppointment(appt.id, {
              status: status === "done" ? "done" : status,
            });
          }
          return json({ ok: true });
        }

        const photoMatch = path.match(/^\/api\/dashboard\/requests\/([^/]+)\/photo$/);
        if (photoMatch && request.method === "GET") {
          const req = await store.getRequest(photoMatch[1]);
          if (!req || req.artisanId !== artisan.id || !req.photoMediaId) {
            return json({ error: "Photo introuvable" }, 404);
          }
          const mediaRes = await whatsapp.downloadMedia(req.photoMediaId);
          return new Response(mediaRes.body, {
            headers: { "content-type": mediaRes.headers.get("content-type") || "image/jpeg" },
          });
        }

        if (path === "/api/dashboard/quotes" && request.method === "POST") {
          const body = await request.json();
          const clientPhone = normalizePhone(body.clientPhone);
          const label = typeof body.label === "string" ? body.label.trim() : "";
          if (clientPhone.length < 8 || clientPhone.length > 15 || !label || label.length > 200 ||
              !Number.isInteger(body.amountCents) || body.amountCents < 1 || body.amountCents > 100_000_000) {
            return json({ error: "clientPhone, label et amountCents requis" }, 400);
          }
          if (body.requestId) {
            const linkedRequest = await store.getRequest(String(body.requestId));
            if (!linkedRequest || linkedRequest.artisanId !== artisan.id) {
              return json({ error: "Demande introuvable" }, 404);
            }
          }
          const client = await store.getOrCreateClient(
            artisan.id,
            clientPhone,
            body.clientName || null,
          );
          const quote = await store.createQuote({
            artisanId: artisan.id,
            clientId: client.id,
            requestId: body.requestId || null,
            label,
            amountCents: body.amountCents,
            nextFollowupAt: addDays(new Date(), 3).toISOString(),
          });
          return json({ quote }, 201);
        }

        const quoteMatch = path.match(/^\/api\/dashboard\/quotes\/([^/]+)$/);
        if (quoteMatch && request.method === "PATCH") {
          const quote = await store.getQuote(quoteMatch[1]);
          if (!quote || quote.artisanId !== artisan.id) return json({ error: "Introuvable" }, 404);
          const { status } = await request.json();
          if (!["accepted", "refused", "expired"].includes(status)) {
            return json({ error: "Statut invalide" }, 400);
          }
          await store.updateQuote(quote.id, { status, nextFollowupAt: null });
          return json({ ok: true });
        }

        if (path === "/api/dashboard/settings" && request.method === "PATCH") {
          const body = await request.json();
          const patch = {};
          if (Number.isInteger(body.depositCents) && body.depositCents >= 0) {
            patch.depositCents = body.depositCents;
          }
          await store.updateArtisan(artisan.id, patch);
          return json({ ok: true });
        }

        if (path === "/api/dashboard/subscribe" && request.method === "POST") {
          const { plan } = await request.json().catch(() => ({}));
          if (plan && !["essentiel", "pro"].includes(plan)) {
            return json({ error: "Formule invalide" }, 400);
          }
          const base = env.APP_BASE_URL || "https://artisanrepond.fr";
          const session = await stripe.createSubscriptionCheckout({
            artisan,
            plan: plan === "pro" ? "pro" : "essentiel",
            successUrl: `${base}/dashboard`,
            cancelUrl: `${base}/dashboard`,
          });
          return json({ url: session.url });
        }

        return json({ error: "Route inconnue" }, 404);
      }

      return json({ error: "Introuvable" }, 404);
    } catch (err) {
      console.error("Unhandled error", err);
      return json({ error: "Erreur interne" }, 500);
    }
  }

  return { fetch: fetchHandler, service, store, handleStripeEvent };
}

export default {
  async fetch(request, env) {
    return createApp(env).fetch(request);
  },
  async scheduled(event, env, ctx) {
    const app = createApp(env);
    ctx.waitUntil(app.service.runScheduled(new Date(event.scheduledTime)));
  },
};

