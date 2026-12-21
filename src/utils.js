// Utilitaires partagés (Worker Cloudflare + tests Node).

export function uid(prefix = "") {
  const rand = crypto.randomUUID().replaceAll("-", "").slice(0, 20);
  return prefix ? `${prefix}_${rand}` : rand;
}

export function nowIso(now = new Date()) {
  return now.toISOString();
}

export function addHours(date, hours) {
  return new Date(date.getTime() + hours * 3600_000);
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * 86400_000);
}

export function normalizePhone(phone = "") {
  return String(phone).replace(/[^\d]/g, "");
}

export function formatEuro(cents) {
  return (cents / 100).toLocaleString("fr-FR", {
    style: "currency",
    currency: "EUR",
  });
}

export function formatSlotFr(iso) {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  }).format(new Date(iso));
}

function parisParts(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function parisLocalTimeToUtc(year, month, day, hour) {
  const target = Date.UTC(year, month - 1, day, hour);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const local = parisParts(new Date(guess));
    const represented = Date.UTC(
      Number(local.year), Number(local.month) - 1, Number(local.day),
      Number(local.hour), Number(local.minute), Number(local.second),
    );
    const correction = target - represented;
    if (!correction) break;
    guess += correction;
  }
  return new Date(guess);
}

/**
 * Génère les prochains créneaux proposés au client en heure locale de Paris.
 * Créneaux V1 : 9 h, 11 h, 14 h et 16 h, sans dimanche, au moins 1 h à l'avance.
 */
export function generateSlots(now = new Date(), takenIso = [], count = 4) {
  const taken = new Set(takenIso.map((t) => new Date(t).toISOString()));
  const slots = [];
  const localToday = parisParts(now);
  const hours = [9, 11, 14, 16];
  for (let dayOffset = 0; dayOffset < 7 && slots.length < count; dayOffset++) {
    const day = new Date(Date.UTC(
      Number(localToday.year), Number(localToday.month) - 1, Number(localToday.day) + dayOffset,
    ));
    if (day.getUTCDay() === 0) continue; // dimanche
    for (const hour of hours) {
      const slot = parisLocalTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour);
      if (slot.getTime() < now.getTime() + 3600_000) continue;
      if (taken.has(slot.toISOString())) continue;
      slots.push(slot.toISOString());
      if (slots.length >= count) break;
    }
  }
  return slots;
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a = "", b = "") {
  const ea = new TextEncoder().encode(String(a));
  const eb = new TextEncoder().encode(String(b));
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function escapeHtml(s = "") {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

