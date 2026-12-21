-- ArtisanRépond — schéma D1 (SQLite) V1
-- Multi-artisans : un seul numéro WhatsApp central, routage par code artisan.

CREATE TABLE IF NOT EXISTS artisans (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,               -- code tapé par le client : « RDV [code] »
  business_name TEXT NOT NULL,
  trade TEXT NOT NULL,                     -- plombier | serrurier | electricien | autre
  owner_name TEXT,
  phone TEXT NOT NULL,                     -- mobile de l'artisan (alertes), format international sans +
  email TEXT,
  city TEXT,
  deposit_cents INTEGER NOT NULL DEFAULT 3000,  -- acompte demandé au client (30 €)
  plan TEXT NOT NULL DEFAULT 'essentiel',  -- essentiel (59 €) | pro (119 €)
  subscription_status TEXT NOT NULL DEFAULT 'trial', -- trial | active | past_due | cancelled
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  dashboard_token_hash TEXT NOT NULL,      -- SHA-256 du jeton d'accès au tableau de bord
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  artisan_id TEXT NOT NULL REFERENCES artisans(id),
  phone TEXT NOT NULL,                     -- numéro WhatsApp du client, sans +
  name TEXT,
  consent_at TEXT,                         -- horodatage du consentement (premier message)
  created_at TEXT NOT NULL,
  UNIQUE (artisan_id, phone)
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  artisan_id TEXT NOT NULL REFERENCES artisans(id),
  client_id TEXT NOT NULL REFERENCES clients(id),
  trade TEXT,
  problem TEXT,
  urgency TEXT,                            -- urgent | today | normal
  address TEXT,
  photo_media_id TEXT,                     -- id média WhatsApp (récupérable via l'API Meta)
  status TEXT NOT NULL DEFAULT 'new',      -- new | awaiting_deposit | confirmed | done | cancelled | deleted
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requests_artisan ON requests(artisan_id, created_at DESC);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  artisan_id TEXT NOT NULL REFERENCES artisans(id),
  client_id TEXT NOT NULL REFERENCES clients(id),
  request_id TEXT NOT NULL REFERENCES requests(id),
  starts_at TEXT NOT NULL,                 -- ISO 8601 UTC
  status TEXT NOT NULL DEFAULT 'tentative',-- tentative | confirmed | cancelled | done | no_show
  reminder_24_sent INTEGER NOT NULL DEFAULT 0,
  reminder_2_sent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_appointments_artisan ON appointments(artisan_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_due ON appointments(status, starts_at);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  artisan_id TEXT NOT NULL REFERENCES artisans(id),
  request_id TEXT REFERENCES requests(id),
  kind TEXT NOT NULL,                      -- deposit | subscription
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'eur',
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | failed | refunded
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  checkout_url TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_artisan ON payments(artisan_id, created_at DESC);

CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY,
  artisan_id TEXT NOT NULL REFERENCES artisans(id),
  client_id TEXT NOT NULL REFERENCES clients(id),
  request_id TEXT REFERENCES requests(id),
  label TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',     -- sent | accepted | refused | expired
  followup_count INTEGER NOT NULL DEFAULT 0,
  next_followup_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quotes_followup ON quotes(status, next_followup_at);

CREATE TABLE IF NOT EXISTS conversation_sessions (
  phone TEXT PRIMARY KEY,
  artisan_id TEXT,
  step TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  request_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS message_log (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL,                 -- in | out
  phone TEXT,
  artisan_id TEXT,
  kind TEXT,
  body TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_message_log_created ON message_log(created_at DESC);

