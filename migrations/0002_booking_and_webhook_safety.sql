-- Empêche les doubles réservations et permet de rejouer les webhooks sans
-- retraiter un message ou un événement déjà terminé.
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_one_per_request
  ON appointments(request_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_active_slot
  ON appointments(artisan_id, starts_at)
  WHERE status IN ('tentative', 'confirmed');

CREATE TABLE IF NOT EXISTS webhook_events (
  source TEXT NOT NULL,                  -- whatsapp | stripe
  event_id TEXT NOT NULL,
  status TEXT NOT NULL,                  -- processing | done
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source, event_id)
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_updated ON webhook_events(updated_at);

