BEGIN;
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS settlement_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS settlement_next_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS settlement_error TEXT;
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS delivery_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ticket_delivery_jobs ADD COLUMN IF NOT EXISTS delivery_payload JSONB;
COMMIT;
