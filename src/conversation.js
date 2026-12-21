// Machine à états de la conversation WhatsApp client + tâches planifiées.
// Le client démarre par « RDV [code artisan] » (lien wa.me prérempli sur la
// fiche Google / le site / la vitrine de l'artisan) : le code route la demande
// vers le bon artisan sur le numéro central unique.
import { generateSlots, formatSlotFr, formatEuro, addDays, nowIso } from "./utils.js";

const URGENCY_LABELS = { urgent: "Urgent, maintenant", today: "Aujourd'hui", normal: "Pas urgent" };

export class ConversationService {
  constructor({ store, whatsapp, stripe, env = {}, now = () => new Date() }) {
    this.store = store;
    this.whatsapp = whatsapp;
    this.stripe = stripe;
    this.env = env;
    this.now = now;
  }

  async #say(phone, text, { log = true } = {}) {
    await this.whatsapp.sendText(phone, text);
    if (log) await this.store.logMessage({ direction: "out", phone, kind: "text", body: text.slice(0, 500) });
  }

  async handleIncoming({ from, text, type, mediaId, interactiveId, profileName }) {
    const phone = from;
    const raw = (text || "").trim();
    const upper = raw.toUpperCase();
    await this.store.logMessage({ direction: "in", phone, kind: type, body: raw.slice(0, 500) });

    // Commandes globales
    if (upper === "SUPPRIMER") {
      await this.store.deleteClientData(phone);
      await this.#say(
        phone,
        "Les informations liées à votre demande ont été supprimées d'ArtisanRépond. Des données de paiement peuvent rester chez Stripe ou dans les écritures comptables, sans lien client dans ArtisanRépond. Merci et bonne journée.",
        { log: false },
      );
      return { action: "deleted" };
    }
    if (upper === "ANNULER" || upper === "STOP") {
      await this.store.deleteSession(phone);
      await this.#say(phone, "Demande annulée. Écrivez « RDV » suivi du code de votre artisan pour recommencer.");
      return { action: "cancelled" };
    }

    let session = await this.store.getSession(phone);

    // Démarrage : « RDV [code] » (ou code seul)
    const codeMatch = upper.match(/^(?:RDV|RENDEZ-VOUS)?\s*([A-Z0-9-]{3,20})$/);
    if (!session || upper.startsWith("RDV")) {
      const code = codeMatch?.[1];
      const artisan = code ? await this.store.getArtisanByCode(code) : null;
      if (!artisan) {
        await this.#say(
          phone,
          "Bonjour ! Pour prendre rendez-vous, écrivez « RDV » suivi du code de votre artisan (ex. RDV DUPONT75). Ce code figure sur sa fiche ou sa vitrine.",
        );
        return { action: "awaiting_code" };
      }
      session = { phone, artisanId: artisan.id, step: "await_problem", data: {} };
      await this.store.upsertSession(phone, session);
      await this.#say(
        phone,
        `Bonjour, vous êtes en contact avec ${artisan.businessName} (${artisan.trade}).\n` +
          `Je vais prendre votre demande en 1 minute. Vos informations servent uniquement à organiser l'intervention (politique de confidentialité : ${this.env.APP_BASE_URL || ""}/privacy). Écrivez SUPPRIMER à tout moment pour effacer vos données personnelles.\n\n` +
          `Quel est le problème ? Décrivez-le en quelques mots (ex. « fuite sous l'évier », « porte claquée, clés à l'intérieur »).`,
      );
      return { action: "started", artisanId: artisan.id };
    }

    const artisan = await this.store.getArtisanById(session.artisanId);
    if (!artisan) {
      await this.store.deleteSession(phone);
      await this.#say(phone, "Oups, cet artisan n'est plus disponible. Écrivez « RDV » suivi d'un autre code.");
      return { action: "artisan_gone" };
    }
    const data = session.data || {};

    switch (session.step) {
      case "await_problem": {
        if (!raw) {
          await this.#say(phone, "Décrivez le problème en quelques mots, svp.");
          return { action: "reprompt" };
        }
        data.problem = raw.slice(0, 500);
        await this.store.upsertSession(phone, { ...session, step: "await_urgency", data });
        await this.whatsapp.sendButtons(phone, "C'est urgent ?", [
          { id: "urgency:urgent", title: "Urgent, maintenant" },
          { id: "urgency:today", title: "Aujourd'hui" },
          { id: "urgency:normal", title: "Pas urgent" },
        ]);
        return { action: "problem_saved" };
      }

      case "await_urgency": {
        const urgency =
          interactiveId?.replace("urgency:", "") ||
          (upper.includes("URGENT") && !upper.includes("PAS") ? "urgent"
            : upper.includes("AUJOURD") ? "today" : "normal");
        data.urgency = ["urgent", "today", "normal"].includes(urgency) ? urgency : "normal";
        await this.store.upsertSession(phone, { ...session, step: "await_address", data });
        await this.#say(phone, "À quelle adresse doit se rendre l'artisan ? (rue, code postal, ville, et code d'accès si besoin)");
        return { action: "urgency_saved" };
      }

      case "await_address": {
        if (raw.length < 8) {
          await this.#say(phone, "Adresse un peu courte : précisez rue, code postal et ville, svp.");
          return { action: "reprompt" };
        }
        data.address = raw.slice(0, 300);
        await this.store.upsertSession(phone, { ...session, step: "await_photo", data });
        await this.#say(
          phone,
          "Pouvez-vous envoyer une photo du problème ? Elle aide l'artisan à préparer le matériel. Sinon, écrivez PASSER.",
        );
        return { action: "address_saved" };
      }

      case "await_photo": {
        if (type === "image" && mediaId) data.photoMediaId = mediaId;
        else if (upper !== "PASSER" && !mediaId) {
          await this.#say(phone, "Envoyez une photo, ou écrivez PASSER pour continuer sans photo.");
          return { action: "reprompt" };
        }
        const slots = await this.#offerSlots(phone, artisan, data, "Choisissez un créneau de rendez-vous :");
        return { action: "photo_saved", slots };
      }

      case "await_slot": {
        const slotIso = interactiveId?.startsWith("slot:")
          ? interactiveId.slice(5)
          : (data.slots || []).find((s) => formatSlotFr(s).toLowerCase().includes(raw.toLowerCase())) || null;
        if (!slotIso || !(data.slots || []).includes(slotIso)) {
          await this.#say(phone, "Choisissez un créneau dans la liste proposée, svp.");
          return { action: "reprompt" };
        }
        data.slot = slotIso;
        await this.store.upsertSession(phone, { ...session, step: "await_name", data });
        if (data.clientName) return this.#finalize({ phone, artisan, data, name: data.clientName });
        await this.#say(phone, "Parfait. À quel nom doit-on réserver le rendez-vous ?");
        return { action: "slot_saved" };
      }

      case "await_name": {
        const name = raw.slice(0, 80) || profileName || "Client";
        data.clientName = name;
        return this.#finalize({ phone, artisan, data, name });
      }

      default: {
        await this.store.deleteSession(phone);
        await this.#say(phone, "Écrivez « RDV » suivi du code de votre artisan pour faire une nouvelle demande.");
        return { action: "reset" };
      }
    }
  }

  async #offerSlots(phone, artisan, data, prompt) {
    const taken = await this.store.listTakenSlots(artisan.id, nowIso(this.now()));
    const slots = generateSlots(this.now(), taken, 4);
    if (!slots.length) {
      await this.store.deleteSession(phone);
      await this.#say(phone, "Aucun créneau n'est disponible cette semaine. Contactez directement l'artisan pour convenir d'une date.");
      return slots;
    }
    data.slots = slots;
    await this.store.upsertSession(phone, { artisanId: artisan.id, step: "await_slot", data });
    await this.whatsapp.sendList(
      phone,
      prompt,
      "Voir les créneaux",
      slots.map((s) => ({
        id: `slot:${s}`,
        title: formatSlotFr(s).replace(/^\w/, (c) => c.toUpperCase()).slice(0, 24),
        description: formatSlotFr(s),
      })),
    );
    return slots;
  }

  async #finalize({ phone, artisan, data, name }) {
    const client = await this.store.getOrCreateClient(artisan.id, phone, name);
    let request;
    let appointment;
    try {
      ({ request, appointment } = await this.store.createBooking(
        {
          artisanId: artisan.id,
          clientId: client.id,
          trade: artisan.trade,
          problem: data.problem,
          urgency: data.urgency,
          address: data.address,
          photoMediaId: data.photoMediaId || null,
          status: "awaiting_deposit",
        },
        {
          artisanId: artisan.id,
          clientId: client.id,
          startsAt: data.slot,
          status: "tentative",
        },
      ));
    } catch (error) {
      if (error?.code !== "BOOKING_SLOT_TAKEN") throw error;
      data.clientName = name;
      const slots = await this.#offerSlots(
        phone, artisan, data,
        "Ce créneau vient d'être réservé. Choisissez-en un autre :",
      );
      return { action: "slot_conflict", slots };
    }
    await this.store.deleteSession(phone);

    const summary =
      `Récapitulatif de votre demande chez ${artisan.businessName} :\n` +
      `• Problème : ${data.problem}\n` +
      `• Urgence : ${URGENCY_LABELS[data.urgency] || data.urgency}\n` +
      `• Adresse : ${data.address}\n` +
      `• Rendez-vous : ${formatSlotFr(data.slot)}\n`;

    let checkoutUrl = null;
    if (this.stripe?.configured !== false && artisan.depositCents > 0) {
      try {
        const base = this.env.APP_BASE_URL || "https://artisanrepond.fr";
        const session = await this.stripe.createDepositCheckout({
          amountCents: artisan.depositCents,
          artisan,
          requestId: request.id,
          successUrl: `${base}/paiement-ok`,
          cancelUrl: `${base}/paiement-annule`,
        });
        checkoutUrl = session.url;
        await this.store.createPayment({
          artisanId: artisan.id,
          requestId: request.id,
          kind: "deposit",
          amountCents: artisan.depositCents,
          stripeSessionId: session.id,
          checkoutUrl,
        });
      } catch (err) {
        console.error("Stripe deposit checkout failed", err);
      }
    }

    if (checkoutUrl) {
      await this.#say(
        phone,
        summary +
          `\nPour bloquer définitivement ce créneau, réglez l'acompte de ${formatEuro(artisan.depositCents)} (déduit de l'intervention) :\n${checkoutUrl}\n\n` +
          `Vous recevrez la confirmation ici dès le paiement reçu.`,
      );
    } else {
      await this.store.updateRequest(request.id, { status: "new" });
      await this.#say(
        phone,
        summary + `\nVotre demande est transmise à l'artisan, qui va vous confirmer le rendez-vous très vite.`,
      );
    }

    await this.#alertArtisan(artisan, { name, phone, data, requestId: request.id });
    return { action: "request_created", requestId: request.id, appointmentId: appointment.id, checkoutUrl };
  }

  async #alertArtisan(artisan, { name, phone, data, requestId }) {
    const text =
      `Nouvelle demande ArtisanRépond\n` +
      `Client : ${name} (${phone})\n` +
      `Problème : ${data.problem} — ${URGENCY_LABELS[data.urgency] || data.urgency}\n` +
      `Adresse : ${data.address}\n` +
      `Créneau choisi : ${formatSlotFr(data.slot)}\n` +
      `Détail dans votre tableau de bord.`;
    try {
      if (this.env.WHATSAPP_TEMPLATE_ARTISAN_ALERT) {
        await this.whatsapp.sendTemplate(artisan.phone, this.env.WHATSAPP_TEMPLATE_ARTISAN_ALERT, [
          name, data.problem, formatSlotFr(data.slot),
        ]);
      } else {
        await this.whatsapp.sendText(artisan.phone, text);
      }
    } catch (err) {
      console.error("Artisan alert failed", requestId, err);
    }
  }

  /** Appelé par le webhook Stripe quand l'acompte est payé. */
  async confirmDeposit(requestId) {
    const request = await this.store.getRequest(requestId);
    if (!request) return null;
    if (["confirmed", "cancelled", "deleted"].includes(request.status)) {
      return { request, appointment: await this.store.getAppointmentByRequest(requestId) };
    }
    const artisan = await this.store.getArtisanById(request.artisanId);
    const client = await this.store.getClientById(request.clientId);
    const appointment = await this.store.getAppointmentByRequest(requestId);
    await this.store.updateRequest(requestId, { status: "confirmed" });
    if (appointment && appointment.status !== "cancelled") {
      await this.store.updateAppointment(appointment.id, { status: "confirmed" });
    }
    if (client && artisan && appointment) {
      await this.#say(
        client.phone,
        `Paiement reçu, merci ! Votre rendez-vous avec ${artisan.businessName} est confirmé le ${formatSlotFr(appointment.startsAt)}.\n` +
          `Adresse : ${request.address}\nVous recevrez un rappel avant l'intervention.`,
      );
    }
    return { request, appointment };
  }

  /** Tâches planifiées (cron horaire) : rappels RDV + relances devis + rétention. */
  async runScheduled(now = this.now()) {
    const results = { reminders24: 0, reminders2: 0, quoteFollowups: 0, purged: 0 };
    const horizon = addDays(now, 1).toISOString();
    const due = await this.store.listDueReminders(now.toISOString(), horizon);

    for (const appt of due) {
      const hoursLeft = (new Date(appt.startsAt) - now) / 3600_000;
      const when = formatSlotFr(appt.startsAt);
      if (hoursLeft <= 24 && !appt.reminder24Sent) {
        const sent = await this.#sendReminder(appt, "24h", when);
        if (sent) {
          await this.store.updateAppointment(appt.id, { reminder24Sent: 1 });
          results.reminders24++;
        }
      }
      if (hoursLeft <= 2 && !appt.reminder2Sent) {
        const sent = await this.#sendReminder(appt, "2h", when);
        if (sent) {
          await this.store.updateAppointment(appt.id, { reminder2Sent: 1 });
          results.reminders2++;
        }
      }
    }

    const quotes = await this.store.listDueQuoteFollowups(now.toISOString());
    for (const quote of quotes) {
      try {
        const text =
          `Bonjour ${quote.client?.name || ""}, c'est ${quote.artisan?.businessName}. ` +
          `Avez-vous eu le temps de regarder le devis « ${quote.label} » (${formatEuro(quote.amountCents)}) ? ` +
          `Répondez ici si vous avez des questions ou si vous souhaitez le valider.`;
        if (this.env.WHATSAPP_TEMPLATE_QUOTE_FOLLOWUP) {
          await this.whatsapp.sendTemplate(quote.client.phone, this.env.WHATSAPP_TEMPLATE_QUOTE_FOLLOWUP, [
            quote.client?.name || "", quote.artisan?.businessName || "", quote.label, formatEuro(quote.amountCents),
          ]);
        } else {
          await this.whatsapp.sendText(quote.client.phone, text);
        }
        const count = quote.followupCount + 1;
        await this.store.updateQuote(quote.id, {
          followupCount: count,
          nextFollowupAt: count >= 3 ? null : addDays(now, 3).toISOString(),
          status: count >= 3 ? "expired" : "sent",
        });
        results.quoteFollowups++;
      } catch (err) {
        console.error("Quote followup failed", quote.id, err);
      }
    }

    // Rétention RGPD : anonymisation des demandes terminées de plus de 24 mois.
    results.purged = await this.store.purgeOldData(addDays(now, -730).toISOString());
    return results;
  }

  async #sendReminder(appt, kind, when) {
    const text =
      `Rappel : votre rendez-vous avec ${appt.artisan?.businessName} est prévu le ${when} ` +
      `(${appt.request?.address || ""}). Merci de confirmer votre présence en répondant à ce message.`;
    try {
      const template =
        kind === "24h" ? this.env.WHATSAPP_TEMPLATE_REMINDER_24H : this.env.WHATSAPP_TEMPLATE_REMINDER_2H;
      if (template) {
        await this.whatsapp.sendTemplate(appt.client.phone, template, [
          appt.client?.name || "", appt.artisan?.businessName || "", when,
        ]);
      } else {
        await this.whatsapp.sendText(appt.client.phone, text);
      }
      return true;
    } catch (err) {
      console.error("Reminder failed", appt.id, err);
      return false;
    }
  }
}

