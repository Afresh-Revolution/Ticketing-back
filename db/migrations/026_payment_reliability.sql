BEGIN;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS manual_evidence JSONB;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS payment_plan TEXT NOT NULL DEFAULT 'full';
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS paid_minor BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0);
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS payment_deadline TIMESTAMPTZ;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS hold_expires_at TIMESTAMPTZ;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS access_token_hash TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS manual_state TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS manual_instructions JSONB;
CREATE TABLE IF NOT EXISTS payment_attempts (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES "Order"(id),
 reference TEXT NOT NULL UNIQUE, provider TEXT NOT NULL CHECK (provider IN ('paystack','manual')),
 amount_minor BIGINT NOT NULL CHECK (amount_minor > 0), currency TEXT NOT NULL DEFAULT 'NGN',
 status TEXT NOT NULL DEFAULT 'pending', authorization_url TEXT,
 provider_transaction_id TEXT UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 confirmed_at TIMESTAMPTZ, metadata JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS payment_attempts_order_idx ON payment_attempts(order_id);
CREATE TABLE IF NOT EXISTS payment_review_history (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES "Order"(id),
 actor_id TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL,
 settlement_reference TEXT UNIQUE, amount_minor BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payment_resolutions (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES "Order"(id),
 attempt_id TEXT UNIQUE REFERENCES payment_attempts(id), reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 resolved_at TIMESTAMPTZ, resolution_evidence TEXT, reviewed_by TEXT
);
CREATE TABLE IF NOT EXISTS ticket_delivery_jobs (
 order_id TEXT PRIMARY KEY REFERENCES "Order"(id), status TEXT NOT NULL DEFAULT 'queued',
 attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 locked_until TIMESTAMPTZ, last_error TEXT, accepted_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS admission_entitlements (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES "Order"(id),
 ticket_type_id TEXT NOT NULL, ordinal INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'valid', checked_in_at TIMESTAMPTZ,
 UNIQUE (order_id, ticket_type_id, ordinal)
);
CREATE INDEX IF NOT EXISTS order_hold_expiry_idx ON "Order"(hold_expires_at) WHERE status <> 'paid';
UPDATE "Order" SET paid_minor = round("totalAmount"::numeric * 100)::bigint WHERE status = 'paid' AND paid_minor = 0;
COMMIT;
