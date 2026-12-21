// Store en mémoire : utilisé par les tests locaux (webhook simulé).
// Il implémente exactement la même interface que le store D1 de production.
import { uid, nowIso } from "./utils.js";

export class MemoryStore {
  constructor() {
    this.artisans = [];
    this.clients = [];
    this.requests = [];
    this.appointments = [];
    this.payments = [];
    this.quotes = [];
    this.sessions = new Map();
    this.messages = [];
    this.webhookEvents = new Map();
  }

  // --- Artisans ---
  async createArtisan(data) {
    const artisan = { id: uid("art"), createdAt: nowIso(), subscriptionStatus: "trial", ...data };
    this.artisans.push(artisan);
    return artisan;
  }
  async getArtisanByCode(code) {
    return this.artisans.find((a) => a.code === code && a.active !== 0) || null;
  }
  async getArtisanById(id) {
    return this.artisans.find((a) => a.id === id) || null;
  }
  async getArtisanByDashboardTokenHash(hash) {
    return this.artisans.find((a) => a.dashboardTokenHash === hash) || null;
  }
  async updateArtisan(id, patch) {
    const a = await this.getArtisanById(id);
    if (a) Object.assign(a, patch);
    return a;
  }

  // --- Clients ---
  async getOrCreateClient(artisanId, phone, name = null) {
    let client = this.clients.find((c) => c.artisanId === artisanId && c.phone === phone);
    if (!client) {
      client = { id: uid("cli"), artisanId, phone, name, createdAt: nowIso() };
      this.clients.push(client);
    } else if (name && !client.name) {
      client.name = name;
    }
    return client;
  }
  async getClientById(id) {
    return this.clients.find((c) => c.id === id) || null;
  }

  // --- Sessions de conversation ---
  async getSession(phone) {
    return this.sessions.get(phone) || null;
  }
  async upsertSession(phone, data) {
    const session = { phone, updatedAt: nowIso(), ...data };
    this.sessions.set(phone, session);
    return session;
  }
  async deleteSession(phone) {
    this.sessions.delete(phone);
  }

  // --- Demandes ---
  async createRequest(data) {
    const req = { id: uid("req"), status: "new", createdAt: nowIso(), updatedAt: nowIso(), ...data };
    this.requests.push(req);
    return req;
  }
  async createBooking(requestData, appointmentData) {
    const conflict = this.appointments.some((a) =>
      a.artisanId === appointmentData.artisanId &&
      a.startsAt === appointmentData.startsAt &&
      ["tentative", "confirmed"].includes(a.status));
    if (conflict) {
      const error = new Error("Ce créneau vient d'être réservé.");
      error.code = "BOOKING_SLOT_TAKEN";
      throw error;
    }
    const request = {
      id: uid("req"), status: "new", createdAt: nowIso(), updatedAt: nowIso(), ...requestData,
    };
    const appointment = {
      id: uid("rdv"), status: "tentative", reminder24Sent: 0, reminder2Sent: 0,
      createdAt: nowIso(), ...appointmentData, requestId: request.id,
    };
    this.requests.push(request);
    this.appointments.push(appointment);
    return { request, appointment };
  }
  async getRequest(id) {
    return this.requests.find((r) => r.id === id) || null;
  }
  async updateRequest(id, patch) {
    const r = await this.getRequest(id);
    if (r) Object.assign(r, patch, { updatedAt: nowIso() });
    return r;
  }
  async listRequests(artisanId, limit = 100) {
    return this.requests
      .filter((r) => r.artisanId === artisanId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((r) => ({ ...r, client: this.clients.find((c) => c.id === r.clientId) || null }));
  }

  // --- Rendez-vous ---
  async createAppointment(data) {
    if (["tentative", "confirmed"].includes(data.status || "tentative") && this.appointments.some((a) =>
      a.artisanId === data.artisanId && a.startsAt === data.startsAt && ["tentative", "confirmed"].includes(a.status))) {
      const error = new Error("Ce créneau vient d'être réservé.");
      error.code = "BOOKING_SLOT_TAKEN";
      throw error;
    }
    const appt = { id: uid("rdv"), status: "tentative", reminder24Sent: 0, reminder2Sent: 0, createdAt: nowIso(), ...data };
    this.appointments.push(appt);
    return appt;
  }
  async getAppointmentByRequest(requestId) {
    return this.appointments.find((a) => a.requestId === requestId) || null;
  }
  async updateAppointment(id, patch) {
    const a = this.appointments.find((x) => x.id === id);
    if (a) Object.assign(a, patch);
    return a || null;
  }
  async listAppointments(artisanId, limit = 100) {
    return this.appointments
      .filter((a) => a.artisanId === artisanId)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .slice(0, limit)
      .map((a) => ({
        ...a,
        request: this.requests.find((r) => r.id === a.requestId) || null,
        client: this.clients.find((c) => c.id === a.clientId) || null,
      }));
  }
  async listTakenSlots(artisanId, fromIso) {
    return this.appointments
      .filter((a) => a.artisanId === artisanId && a.startsAt >= fromIso && ["tentative", "confirmed"].includes(a.status))
      .map((a) => a.startsAt);
  }
  async listDueReminders(now, horizon) {
    return this.appointments
      .filter((a) => a.status === "confirmed" && a.startsAt > now && a.startsAt <= horizon)
      .map((a) => ({
        ...a,
        request: this.requests.find((r) => r.id === a.requestId) || null,
        client: this.clients.find((c) => c.id === a.clientId) || null,
        artisan: this.artisans.find((x) => x.id === a.artisanId) || null,
      }));
  }

  // --- Paiements ---
  async createPayment(data) {
    const p = { id: uid("pay"), status: "pending", currency: "eur", createdAt: nowIso(), ...data };
    this.payments.push(p);
    return p;
  }
  async getPaymentByStripeSession(sessionId) {
    return this.payments.find((p) => p.stripeSessionId === sessionId) || null;
  }
  async updatePayment(id, patch) {
    const p = this.payments.find((x) => x.id === id);
    if (p) Object.assign(p, patch);
    return p || null;
  }
  async listPayments(artisanId, limit = 100) {
    return this.payments
      .filter((p) => p.artisanId === artisanId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  // --- Devis ---
  async createQuote(data) {
    const q = { id: uid("dev"), status: "sent", followupCount: 0, createdAt: nowIso(), ...data };
    this.quotes.push(q);
    return q;
  }
  async getQuote(id) {
    return this.quotes.find((q) => q.id === id) || null;
  }
  async updateQuote(id, patch) {
    const q = await this.getQuote(id);
    if (q) Object.assign(q, patch);
    return q;
  }
  async listQuotes(artisanId, limit = 100) {
    return this.quotes
      .filter((q) => q.artisanId === artisanId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((q) => ({ ...q, client: this.clients.find((c) => c.id === q.clientId) || null }));
  }
  async listDueQuoteFollowups(now) {
    return this.quotes
      .filter((q) => q.status === "sent" && q.nextFollowupAt && q.nextFollowupAt <= now && q.followupCount < 3)
      .map((q) => ({
        ...q,
        client: this.clients.find((c) => c.id === q.clientId) || null,
        artisan: this.artisans.find((a) => a.id === q.artisanId) || null,
      }));
  }

  // --- RGPD / rétention ---
  async #deleteClientById(clientId) {
    const client = this.clients.find((c) => c.id === clientId);
    if (!client) return null;
    const requestIds = new Set(this.requests.filter((r) => r.clientId === clientId).map((r) => r.id));
    for (const payment of this.payments) {
      if (requestIds.has(payment.requestId)) {
        payment.requestId = null;
        payment.stripeSessionId = null;
        payment.stripePaymentIntentId = null;
        payment.checkoutUrl = null;
      }
    }
    this.appointments = this.appointments.filter((a) => a.clientId !== clientId);
    this.quotes = this.quotes.filter((q) => q.clientId !== clientId);
    this.requests = this.requests.filter((r) => r.clientId !== clientId);
    this.clients = this.clients.filter((c) => c.id !== clientId);
    return client.phone;
  }
  async deleteClientData(phone) {
    const clientIds = this.clients.filter((c) => c.phone === phone).map((c) => c.id);
    for (const clientId of clientIds) await this.#deleteClientById(clientId);
    this.messages = this.messages.filter((m) => m.phone !== phone);
    this.sessions.delete(phone);
    return clientIds.length;
  }
  async purgeOldData(cutoffIso) {
    const eligible = this.clients.filter((client) =>
      client.createdAt < cutoffIso &&
      !this.requests.some((r) => r.clientId === client.id && r.createdAt >= cutoffIso) &&
      !this.quotes.some((q) => q.clientId === client.id && q.createdAt >= cutoffIso) &&
      !this.appointments.some((a) => a.clientId === client.id &&
        (a.createdAt >= cutoffIso || ["tentative", "confirmed"].includes(a.status))));
    const oldPhones = new Set();
    for (const client of eligible) {
      const phone = await this.#deleteClientById(client.id);
      if (phone) oldPhones.add(phone);
    }
    this.messages = this.messages.filter((entry) => entry.createdAt >= cutoffIso);
    for (const phone of oldPhones) {
      if (!this.clients.some((client) => client.phone === phone)) {
        this.messages = this.messages.filter((entry) => entry.phone !== phone);
      }
    }
    for (const [phone, s] of this.sessions) {
      if (s.updatedAt < cutoffIso) this.sessions.delete(phone);
    }
    const eventCutoff = Date.now() - 90 * 86400_000;
    for (const [key, event] of this.webhookEvents) {
      if (Date.parse(event.updatedAt) < eventCutoff) this.webhookEvents.delete(key);
    }
    return eligible.length;
  }

  async claimWebhookEvent(source, eventId, now = new Date()) {
    const key = `${source}:${eventId}`;
    const current = this.webhookEvents.get(key);
    if (current?.status === "done") return false;
    if (current?.status === "processing" && now.getTime() - Date.parse(current.updatedAt) < 5 * 60_000) return false;
    this.webhookEvents.set(key, { status: "processing", updatedAt: now.toISOString() });
    return true;
  }
  async completeWebhookEvent(source, eventId) {
    this.webhookEvents.set(`${source}:${eventId}`, { status: "done", updatedAt: nowIso() });
  }
  async releaseWebhookEvent(source, eventId) {
    const key = `${source}:${eventId}`;
    if (this.webhookEvents.get(key)?.status === "processing") this.webhookEvents.delete(key);
  }

  async logMessage(entry) {
    this.messages.push({ id: uid("msg"), createdAt: nowIso(), ...entry });
  }
}

