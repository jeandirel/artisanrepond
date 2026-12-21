// Store de production sur Cloudflare D1.
// Même interface que MemoryStore (tests). Conversion snake_case <-> camelCase ici.
import { uid, nowIso } from "./utils.js";

const toCamel = (row) => {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return out;
};
const toSnake = (key) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export class D1Store {
  constructor(db) {
    this.db = db;
  }

  async #one(sql, ...params) {
    return toCamel(await this.db.prepare(sql).bind(...params).first());
  }
  async #all(sql, ...params) {
    const { results } = await this.db.prepare(sql).bind(...params).all();
    return results.map(toCamel);
  }
  #insertStatement(table, data) {
    const keys = Object.keys(data);
    const sql = `INSERT INTO ${table} (${keys.map(toSnake).join(",")}) VALUES (${keys.map(() => "?").join(",")})`;
    return this.db.prepare(sql).bind(...keys.map((k) => data[k] ?? null));
  }
  async #insert(table, data) {
    await this.#insertStatement(table, data).run();
    return data;
  }
  async #update(table, id, patch) {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${toSnake(k)} = ?`).join(", ")} WHERE id = ?`;
    await this.db.prepare(sql).bind(...keys.map((k) => patch[k] ?? null), id).run();
  }

  // --- Artisans ---
  async createArtisan(data) {
    const artisan = { id: uid("art"), createdAt: nowIso(), subscriptionStatus: "trial", active: 1, ...data };
    await this.#insert("artisans", artisan);
    return artisan;
  }
  getArtisanByCode(code) {
    return this.#one("SELECT * FROM artisans WHERE code = ? AND active = 1", code);
  }
  getArtisanById(id) {
    return this.#one("SELECT * FROM artisans WHERE id = ?", id);
  }
  getArtisanByDashboardTokenHash(hash) {
    return this.#one("SELECT * FROM artisans WHERE dashboard_token_hash = ?", hash);
  }
  async updateArtisan(id, patch) {
    await this.#update("artisans", id, patch);
    return this.getArtisanById(id);
  }

  // --- Clients ---
  async getOrCreateClient(artisanId, phone, name = null) {
    const candidate = { id: uid("cli"), artisanId, phone, name, consentAt: nowIso(), createdAt: nowIso() };
    await this.db.prepare(
      `INSERT INTO clients (id, artisan_id, phone, name, consent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(artisan_id, phone) DO NOTHING`,
    ).bind(candidate.id, artisanId, phone, name, candidate.consentAt, candidate.createdAt).run();
    const client = await this.#one(
      "SELECT * FROM clients WHERE artisan_id = ? AND phone = ?",
      artisanId, phone,
    );
    if (client && name && !client.name) {
      await this.#update("clients", client.id, { name });
      client.name = name;
    }
    return client;
  }
  getClientById(id) {
    return this.#one("SELECT * FROM clients WHERE id = ?", id);
  }

  // --- Sessions ---
  async getSession(phone) {
    const row = await this.db
      .prepare("SELECT * FROM conversation_sessions WHERE phone = ?")
      .bind(phone)
      .first();
    if (!row) return null;
    return {
      phone: row.phone,
      artisanId: row.artisan_id,
      step: row.step,
      data: JSON.parse(row.data_json || "{}"),
      requestId: row.request_id,
      updatedAt: row.updated_at,
    };
  }
  async upsertSession(phone, { artisanId = null, step, data = {}, requestId = null }) {
    await this.db
      .prepare(
        `INSERT INTO conversation_sessions (phone, artisan_id, step, data_json, request_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(phone) DO UPDATE SET artisan_id=excluded.artisan_id, step=excluded.step,
           data_json=excluded.data_json, request_id=excluded.request_id, updated_at=excluded.updated_at`,
      )
      .bind(phone, artisanId, step, JSON.stringify(data), requestId, nowIso())
      .run();
  }
  async deleteSession(phone) {
    await this.db.prepare("DELETE FROM conversation_sessions WHERE phone = ?").bind(phone).run();
  }

  // --- Demandes ---
  async createRequest(data) {
    const req = { id: uid("req"), status: "new", createdAt: nowIso(), updatedAt: nowIso(), ...data };
    await this.#insert("requests", req);
    return req;
  }
  async createBooking(requestData, appointmentData) {
    const request = {
      id: uid("req"), status: "new", createdAt: nowIso(), updatedAt: nowIso(), ...requestData,
    };
    const appointment = {
      id: uid("rdv"), status: "tentative", reminder24Sent: 0, reminder2Sent: 0,
      createdAt: nowIso(), ...appointmentData, requestId: request.id,
    };
    try {
      await this.db.batch([
        this.#insertStatement("requests", request),
        this.#insertStatement("appointments", appointment),
      ]);
    } catch (error) {
      if (/unique constraint failed: appointments\.(artisan_id, starts_at|request_id)/i.test(String(error?.message))) {
        const conflict = new Error("Ce créneau vient d'être réservé.");
        conflict.code = "BOOKING_SLOT_TAKEN";
        throw conflict;
      }
      throw error;
    }
    return { request, appointment };
  }
  getRequest(id) {
    return this.#one("SELECT * FROM requests WHERE id = ?", id);
  }
  async updateRequest(id, patch) {
    await this.#update("requests", id, { ...patch, updatedAt: nowIso() });
    return this.getRequest(id);
  }
  async listRequests(artisanId, limit = 100) {
    const rows = await this.#all(
      `SELECT r.*, c.phone AS client_phone, c.name AS client_name
       FROM requests r JOIN clients c ON c.id = r.client_id
       WHERE r.artisan_id = ? ORDER BY r.created_at DESC LIMIT ?`,
      artisanId, limit,
    );
    return rows.map((r) => ({ ...r, client: { phone: r.clientPhone, name: r.clientName } }));
  }

  // --- Rendez-vous ---
  async createAppointment(data) {
    const appt = {
      id: uid("rdv"), status: "tentative", reminder24Sent: 0, reminder2Sent: 0,
      createdAt: nowIso(), ...data,
    };
    try {
      await this.#insert("appointments", appt);
    } catch (error) {
      if (/unique constraint failed: appointments\.(artisan_id, starts_at|request_id)/i.test(String(error?.message))) {
        const conflict = new Error("Ce créneau vient d'être réservé.");
        conflict.code = "BOOKING_SLOT_TAKEN";
        throw conflict;
      }
      throw error;
    }
    return appt;
  }
  getAppointmentByRequest(requestId) {
    return this.#one("SELECT * FROM appointments WHERE request_id = ?", requestId);
  }
  async updateAppointment(id, patch) {
    await this.#update("appointments", id, patch);
    return this.#one("SELECT * FROM appointments WHERE id = ?", id);
  }
  async listAppointments(artisanId, limit = 100) {
    const rows = await this.#all(
      `SELECT a.*, c.phone AS client_phone, c.name AS client_name,
              r.problem AS request_problem, r.address AS request_address
       FROM appointments a
       JOIN clients c ON c.id = a.client_id
       JOIN requests r ON r.id = a.request_id
       WHERE a.artisan_id = ? ORDER BY a.starts_at ASC LIMIT ?`,
      artisanId, limit,
    );
    return rows.map((a) => ({
      ...a,
      client: { phone: a.clientPhone, name: a.clientName },
      request: { problem: a.requestProblem, address: a.requestAddress },
    }));
  }
  async listTakenSlots(artisanId, fromIso) {
    const rows = await this.#all(
      "SELECT starts_at FROM appointments WHERE artisan_id = ? AND starts_at >= ? AND status IN ('tentative','confirmed')",
      artisanId, fromIso,
    );
    return rows.map((r) => r.startsAt);
  }
  async listDueReminders(now, horizon) {
    const rows = await this.#all(
      `SELECT a.*, c.phone AS client_phone, c.name AS client_name,
              r.problem AS request_problem, r.address AS request_address,
              art.business_name AS artisan_business_name, art.phone AS artisan_phone
       FROM appointments a
       JOIN clients c ON c.id = a.client_id
       JOIN requests r ON r.id = a.request_id
       JOIN artisans art ON art.id = a.artisan_id
       WHERE a.status = 'confirmed' AND a.starts_at > ? AND a.starts_at <= ?`,
      now, horizon,
    );
    return rows.map((a) => ({
      ...a,
      client: { phone: a.clientPhone, name: a.clientName },
      request: { problem: a.requestProblem, address: a.requestAddress },
      artisan: { businessName: a.artisanBusinessName, phone: a.artisanPhone },
    }));
  }

  // --- Paiements ---
  async createPayment(data) {
    const p = { id: uid("pay"), status: "pending", createdAt: nowIso(), ...data };
    await this.#insert("payments", p);
    return p;
  }
  getPaymentByStripeSession(sessionId) {
    return this.#one("SELECT * FROM payments WHERE stripe_session_id = ?", sessionId);
  }
  async updatePayment(id, patch) {
    await this.#update("payments", id, patch);
    return this.#one("SELECT * FROM payments WHERE id = ?", id);
  }
  listPayments(artisanId, limit = 100) {
    return this.#all(
      "SELECT * FROM payments WHERE artisan_id = ? ORDER BY created_at DESC LIMIT ?",
      artisanId, limit,
    );
  }

  // --- Devis ---
  async createQuote(data) {
    const q = { id: uid("dev"), status: "sent", followupCount: 0, createdAt: nowIso(), ...data };
    await this.#insert("quotes", q);
    return q;
  }
  getQuote(id) {
    return this.#one("SELECT * FROM quotes WHERE id = ?", id);
  }
  async updateQuote(id, patch) {
    await this.#update("quotes", id, patch);
    return this.getQuote(id);
  }
  async listQuotes(artisanId, limit = 100) {
    const rows = await this.#all(
      `SELECT q.*, c.phone AS client_phone, c.name AS client_name
       FROM quotes q JOIN clients c ON c.id = q.client_id
       WHERE q.artisan_id = ? ORDER BY q.created_at DESC LIMIT ?`,
      artisanId, limit,
    );
    return rows.map((q) => ({ ...q, client: { phone: q.clientPhone, name: q.clientName } }));
  }
  async listDueQuoteFollowups(now) {
    const rows = await this.#all(
      `SELECT q.*, c.phone AS client_phone, c.name AS client_name,
              art.business_name AS artisan_business_name
       FROM quotes q
       JOIN clients c ON c.id = q.client_id
       JOIN artisans art ON art.id = q.artisan_id
       WHERE q.status = 'sent' AND q.next_followup_at IS NOT NULL
         AND q.next_followup_at <= ? AND q.followup_count < 3`,
      now,
    );
    return rows.map((q) => ({
      ...q,
      client: { phone: q.clientPhone, name: q.clientName },
      artisan: { businessName: q.artisanBusinessName },
    }));
  }

  // --- RGPD / rétention ---
  async #deleteClientById(clientId) {
    const client = await this.#one("SELECT phone FROM clients WHERE id = ?", clientId);
    if (!client) return null;
    await this.db.batch([
      this.db.prepare(
        `UPDATE payments SET request_id=NULL, stripe_session_id=NULL,
           stripe_payment_intent_id=NULL, checkout_url=NULL
         WHERE request_id IN (SELECT id FROM requests WHERE client_id = ?)`
      ).bind(clientId),
      this.db.prepare("DELETE FROM appointments WHERE client_id = ?").bind(clientId),
      this.db.prepare("DELETE FROM quotes WHERE client_id = ?").bind(clientId),
      this.db.prepare("DELETE FROM requests WHERE client_id = ?").bind(clientId),
      this.db.prepare("DELETE FROM clients WHERE id = ?").bind(clientId),
    ]);
    return client.phone;
  }
  async deleteClientData(phone) {
    const clients = await this.#all("SELECT id FROM clients WHERE phone = ?", phone);
    for (const c of clients) await this.#deleteClientById(c.id);
    await this.db.prepare("DELETE FROM message_log WHERE phone = ?").bind(phone).run();
    await this.deleteSession(phone);
    return clients.length;
  }

  async claimWebhookEvent(source, eventId, now = new Date()) {
    const updatedAt = now.toISOString();
    const leaseExpiredBefore = new Date(now.getTime() - 5 * 60_000).toISOString();
    const result = await this.db.prepare(
      `INSERT INTO webhook_events (source, event_id, status, updated_at)
       VALUES (?, ?, 'processing', ?)
       ON CONFLICT(source, event_id) DO UPDATE SET status='processing', updated_at=excluded.updated_at
       WHERE webhook_events.status='failed' OR webhook_events.updated_at < ?`,
    ).bind(source, eventId, updatedAt, leaseExpiredBefore).run();
    return (result.meta?.changes || 0) > 0;
  }
  async completeWebhookEvent(source, eventId) {
    await this.db.prepare(
      "UPDATE webhook_events SET status='done', updated_at=? WHERE source=? AND event_id=?",
    ).bind(nowIso(), source, eventId).run();
  }
  async releaseWebhookEvent(source, eventId) {
    await this.db.prepare(
      "DELETE FROM webhook_events WHERE source=? AND event_id=? AND status='processing'",
    ).bind(source, eventId).run();
  }
  async purgeOldData(cutoffIso) {
    const clients = await this.#all(
      `SELECT c.id, c.phone FROM clients c
       WHERE c.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.client_id = c.id AND r.created_at >= ?)
         AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.client_id = c.id AND q.created_at >= ?)
         AND NOT EXISTS (
           SELECT 1 FROM appointments a WHERE a.client_id = c.id
             AND (a.created_at >= ? OR a.status IN ('tentative','confirmed'))
         )`,
      cutoffIso, cutoffIso, cutoffIso, cutoffIso,
    );
    const oldPhones = new Set();
    for (const client of clients) {
      const phone = await this.#deleteClientById(client.id);
      if (phone) oldPhones.add(phone);
    }
    await this.db.prepare("DELETE FROM message_log WHERE created_at < ?").bind(cutoffIso).run();
    for (const phone of oldPhones) {
      const retained = await this.#one("SELECT id FROM clients WHERE phone = ? LIMIT 1", phone);
      if (!retained) await this.db.prepare("DELETE FROM message_log WHERE phone = ?").bind(phone).run();
    }
    await this.db
      .prepare("DELETE FROM conversation_sessions WHERE updated_at < ?")
      .bind(cutoffIso)
      .run();
    await this.db
      .prepare("DELETE FROM webhook_events WHERE updated_at < ?")
      .bind(new Date(Date.now() - 90 * 86400_000).toISOString())
      .run();
    return clients.length;
  }

  async logMessage(entry) {
    await this.#insert("message_log", { id: uid("msg"), createdAt: nowIso(), ...entry });
  }
}

