BEGIN;
ALTER TABLE "NotificationPreference" ADD COLUMN IF NOT EXISTS quiet_start SMALLINT CHECK(quiet_start BETWEEN 0 AND 23);
ALTER TABLE "NotificationPreference" ADD COLUMN IF NOT EXISTS quiet_end SMALLINT CHECK(quiet_end BETWEEN 0 AND 23);
ALTER TABLE "NotificationPreference" ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Lagos';
CREATE TABLE IF NOT EXISTS event_reminders (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL,
 event_id TEXT NOT NULL REFERENCES "Event"(id) ON DELETE CASCADE,
 lead_minutes INTEGER NOT NULL CHECK(lead_minutes IN(60,1440,10080)),
 push_enabled BOOLEAN NOT NULL DEFAULT false,notify_changes BOOLEAN NOT NULL DEFAULT true,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','cancelled','completed')),
 snapshot JSONB NOT NULL DEFAULT '{}',next_check_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,event_id)
);
CREATE INDEX IF NOT EXISTS event_reminders_due_idx ON event_reminders(next_check_at) WHERE status='active';
CREATE TABLE IF NOT EXISTS notification_deliveries (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL,
 event_id TEXT REFERENCES "Event"(id) ON DELETE SET NULL,
 reminder_id TEXT REFERENCES event_reminders(id) ON DELETE CASCADE,
 dedupe_key TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,
 source_start TEXT,hidden_at TIMESTAMPTZ,
 available_at TIMESTAMPTZ NOT NULL DEFAULT now(),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),read_at TIMESTAMPTZ,
 push_status TEXT NOT NULL DEFAULT 'not_requested',push_attempts INTEGER NOT NULL DEFAULT 0,
 push_next_at TIMESTAMPTZ NOT NULL DEFAULT now(),locked_until TIMESTAMPTZ,last_error TEXT
);
CREATE INDEX IF NOT EXISTS notification_inbox_idx ON notification_deliveries(user_id,created_at DESC,id);
CREATE INDEX IF NOT EXISTS notification_push_due_idx ON notification_deliveries(push_next_at) WHERE push_status IN('queued','retry');
ALTER TABLE event_reminders DROP CONSTRAINT IF EXISTS event_reminders_user_id_fkey;
ALTER TABLE notification_deliveries DROP CONSTRAINT IF EXISTS notification_deliveries_user_id_fkey;
COMMIT;
