BEGIN;
CREATE TABLE IF NOT EXISTS managed_campaigns (
 id TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES "Event"(id),owner_id TEXT NOT NULL,
 objective TEXT NOT NULL,city TEXT NOT NULL,category TEXT NOT NULL,creative_url TEXT,
 placement TEXT NOT NULL CHECK(placement IN ('web_discovery','mobile_discovery')),
 starts_at TIMESTAMPTZ NOT NULL,ends_at TIMESTAMPTZ NOT NULL CHECK(ends_at>starts_at),
 budget_minor BIGINT NOT NULL CHECK(budget_minor>0),booked_minor BIGINT NOT NULL DEFAULT 0,
 estimated_minor BIGINT NOT NULL DEFAULT 0,reconciled_minor BIGINT NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','approved','rejected','active','paused','completed','cancelled')),
 review_reason TEXT,reviewed_by TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(booked_minor>=0 AND booked_minor<=budget_minor),CHECK(reconciled_minor>=0 AND reconciled_minor<=budget_minor)
);
CREATE TABLE IF NOT EXISTS campaign_metric_events (
 id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL REFERENCES managed_campaigns(id),kind TEXT NOT NULL CHECK(kind IN ('impression','visit','checkout_start')),
 session_hash TEXT NOT NULL,day DATE NOT NULL DEFAULT CURRENT_DATE,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),UNIQUE(campaign_id,kind,session_hash,day)
);
CREATE TABLE IF NOT EXISTS campaign_order_attribution (
 order_id TEXT PRIMARY KEY REFERENCES "Order"(id),campaign_id TEXT NOT NULL REFERENCES managed_campaigns(id),acquired_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS growth_prospects (
 id TEXT PRIMARY KEY,name TEXT NOT NULL,partner_type TEXT NOT NULL CHECK(partner_type IN ('organizer','venue','campus','ambassador','vendor')),
 source TEXT NOT NULL,owner_id TEXT NOT NULL,stage TEXT NOT NULL DEFAULT 'new',next_followup TIMESTAMPTZ,
 notes TEXT NOT NULL DEFAULT '',contact_email TEXT,communication_consent BOOLEAN NOT NULL DEFAULT false,
 linked_organizer_id TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS managed_campaigns_window_idx ON managed_campaigns(placement,status,starts_at,ends_at);
COMMIT;
