// Intégration Stripe par Checkout (liens de paiement).
// Secrets requis : STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET.
// Prix d'abonnement à créer dans Stripe : STRIPE_PRICE_ESSENTIEL (59 €/mois),
// STRIPE_PRICE_PRO (119 €/mois). Coupons pilote optionnels pour le 1er mois à 49 €.
import { timingSafeEqual } from "./utils.js";

function formEncode(obj, prefix = "", out = []) {
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === "object" && !Array.isArray(value)) {
      formEncode(value, name, out);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (typeof item === "object") formEncode(item, `${name}[${i}]`, out);
        else out.push([`${name}[${i}]`, String(item)]);
      });
    } else {
      out.push([name, String(value)]);
    }
  }
  return out;
}

export class StripeClient {
  constructor(env, fetchFn = fetch) {
    this.secretKey = env.STRIPE_SECRET_KEY;
    this.env = env;
    this.fetch = fetchFn;
  }

  get configured() {
    return Boolean(this.secretKey);
  }

  async #post(path, params) {
    if (!this.configured) throw new Error("Stripe non configuré (STRIPE_SECRET_KEY)");
    const body = new URLSearchParams(formEncode(params)).toString();
    const res = await this.fetch(`https://api.stripe.com/v1${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe ${res.status}: ${data?.error?.message || "erreur"}`);
    return data;
  }

  /** Lien de paiement de l'acompte client pour bloquer le rendez-vous. */
  createDepositCheckout({ amountCents, artisan, requestId, successUrl, cancelUrl }) {
    return this.#post("/checkout/sessions", {
      mode: "payment",
      success_url: successUrl,
      cancel_url: cancelUrl,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: amountCents,
            product_data: {
              name: `Acompte rendez-vous — ${artisan.businessName}`,
              description: "Acompte déduit du montant de l'intervention.",
            },
          },
        },
      ],
      metadata: { kind: "deposit", request_id: requestId, artisan_id: artisan.id },
      payment_intent_data: {
        metadata: { kind: "deposit", request_id: requestId, artisan_id: artisan.id },
      },
    });
  }

  /** Abonnement artisan : pilote 49 € le 1er mois (coupon), puis 59 € ou 119 €/mois. */
  createSubscriptionCheckout({ artisan, plan, successUrl, cancelUrl }) {
    const priceId =
      plan === "pro" ? this.env.STRIPE_PRICE_PRO : this.env.STRIPE_PRICE_ESSENTIEL;
    if (!priceId) throw new Error(`Prix Stripe manquant pour le plan ${plan}`);
    const coupon =
      plan === "pro" ? this.env.STRIPE_COUPON_PILOT_PRO : this.env.STRIPE_COUPON_PILOT_ESSENTIEL;
    return this.#post("/checkout/sessions", {
      mode: "subscription",
      success_url: successUrl,
      cancel_url: cancelUrl,
      line_items: [{ quantity: 1, price: priceId }],
      ...(coupon ? { discounts: [{ coupon }] } : {}),
      ...(artisan.stripeCustomerId ? { customer: artisan.stripeCustomerId } : {}),
      metadata: { kind: "subscription", artisan_id: artisan.id, plan },
      subscription_data: { metadata: { artisan_id: artisan.id, plan } },
    });
  }
}

/** Vérifie la signature d'un webhook Stripe (en-tête Stripe-Signature). */
export async function verifyStripeSignature(rawBody, signatureHeader, webhookSecret, toleranceSec = 300) {
  if (typeof webhookSecret !== "string" || !webhookSecret.trim() || !signatureHeader) return false;
  const parts = signatureHeader.split(",").map((part) => part.trim().split("=", 2));
  const timestampText = parts.find(([key]) => key === "t")?.[1];
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  const timestamp = Number(timestampText);
  if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false;
  if (!signatures.length || signatures.some((value) => !/^[0-9a-f]{64}$/i.test(value || ""))) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  let valid = false;
  for (const signature of signatures) valid = timingSafeEqual(hex, signature.toLowerCase()) || valid;
  return valid;
}

