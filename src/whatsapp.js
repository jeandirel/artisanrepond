// Client WhatsApp Business Platform (Meta Graph API).
// Secrets requis : WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID (voir README).
// Aucune clé en dur : tout vient des variables d'environnement du Worker.
import { timingSafeEqual } from "./utils.js";

export class WhatsAppClient {
  constructor(env, fetchFn = fetch) {
    this.token = env.WHATSAPP_TOKEN;
    this.phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
    this.version = env.WHATSAPP_API_VERSION || "v22.0";
    this.fetch = fetchFn;
  }

  get configured() {
    return Boolean(this.token && this.phoneNumberId);
  }

  async #send(payload) {
    if (!this.configured) throw new Error("WhatsApp non configuré (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)");
    const res = await this.fetch(
      `https://graph.facebook.com/${this.version}/${this.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`WhatsApp API ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
    }
    return body;
  }

  sendText(to, body) {
    return this.#send({ to, type: "text", text: { body, preview_url: true } });
  }

  // Boutons de réponse rapide (3 max chez Meta).
  sendButtons(to, body, buttons) {
    return this.#send({
      to,
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({
            type: "reply",
            reply: { id: b.id, title: b.title.slice(0, 20) },
          })),
        },
      },
    });
  }

  // Liste de choix (créneaux).
  sendList(to, body, buttonLabel, rows) {
    return this.#send({
      to,
      type: "interactive",
      interactive: {
        type: "list",
        body: { text: body },
        action: {
          button: buttonLabel.slice(0, 20),
          sections: [
            {
              title: "Créneaux",
              rows: rows.slice(0, 10).map((r) => ({
                id: r.id,
                title: r.title.slice(0, 24),
                description: (r.description || "").slice(0, 72),
              })),
            },
          ],
        },
      },
    });
  }

  // Message modèle approuvé par Meta (obligatoire hors fenêtre de 24 h :
  // rappels de rendez-vous, relances de devis, alertes artisan).
  sendTemplate(to, templateName, params = [], language = "fr") {
    return this.#send({
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: language },
        components: params.length
          ? [
              {
                type: "body",
                parameters: params.map((p) => ({ type: "text", text: String(p) })),
              },
            ]
          : [],
      },
    });
  }

  // Récupère l'URL temporaire d'un média (photo envoyée par le client).
  async getMediaUrl(mediaId) {
    const res = await this.fetch(`https://graph.facebook.com/${this.version}/${mediaId}`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) throw new Error(`WhatsApp media ${res.status}`);
    const data = await res.json();
    return data.url;
  }

  async downloadMedia(mediaId) {
    const url = await this.getMediaUrl(mediaId);
    const res = await this.fetch(url, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) throw new Error(`WhatsApp media download ${res.status}`);
    return res;
  }
}

/**
 * Extrait les messages entrants d'un payload webhook Meta.
 * Retourne [{ from, type, text, mediaId, interactiveId, profileName, messageId }]
 */
export function parseWhatsAppWebhook(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const profileName = value.contacts?.[0]?.profile?.name || null;
      for (const msg of value.messages || []) {
        out.push({
          from: msg.from,
          type: msg.type,
          text: msg.text?.body || msg.button?.text || null,
          mediaId: msg.image?.id || msg.document?.id || null,
          interactiveId:
            msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id || null,
          profileName,
          messageId: msg.id,
        });
      }
    }
  }
  return out;
}

/** Vérifie la signature X-Hub-Signature-256 de Meta. */
export async function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (typeof appSecret !== "string" || !appSecret.trim()) return false;
  if (!/^sha256=[0-9a-f]{64}$/i.test(signatureHeader || "")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(hex, signatureHeader.slice("sha256=".length).toLowerCase());
}

