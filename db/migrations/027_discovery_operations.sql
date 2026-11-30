BEGIN;
ALTER TABLE "TicketType" ADD COLUMN IF NOT EXISTS sales_from TIMESTAMPTZ;
ALTER TABLE "TicketType" ADD COLUMN IF NOT EXISTS sales_until TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS whatsapp_sessions (
 contact_id TEXT PRIMARY KEY, recipient TEXT NOT NULL, filters JSONB NOT NULL DEFAULT '{}',
 results JSONB NOT NULL DEFAULT '[]', last_message_at TIMESTAMPTZ NOT NULL,
 last_processed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ NOT NULL,
 handoff BOOLEAN NOT NULL DEFAULT false, assigned_to TEXT, resolved_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS whatsapp_inbox (
 id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, recipient TEXT NOT NULL,
 body TEXT NOT NULL, sent_at TIMESTAMPTZ NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
 attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS whatsapp_outbox (
 id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, recipient TEXT NOT NULL,
 body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', provider_id TEXT UNIQUE,
 attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 locked_until TIMESTAMPTZ, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS whatsapp_consent (
 contact_id TEXT NOT NULL, purpose TEXT NOT NULL, granted BOOLEAN NOT NULL,
 source TEXT NOT NULL, changed_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(contact_id,purpose)
);
CREATE TABLE IF NOT EXISTS whatsapp_delivery_events (
 provider_id TEXT NOT NULL,status TEXT NOT NULL,event_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(provider_id,status,event_at)
);
COMMIT;
