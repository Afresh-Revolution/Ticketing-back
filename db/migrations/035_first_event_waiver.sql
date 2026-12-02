BEGIN;
CREATE TABLE IF NOT EXISTS first_event_policy (
 id INTEGER PRIMARY KEY CHECK(id=1),enabled BOOLEAN NOT NULL DEFAULT false,
 starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),expires_at TIMESTAMPTZ,
 version INTEGER NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(expires_at IS NULL OR expires_at>starts_at)
);
INSERT INTO first_event_policy(id) VALUES(1) ON CONFLICT DO NOTHING;
-- Deliberately retained across account/event deletion to prevent benefit recycling.
CREATE TABLE IF NOT EXISTS first_event_eligibility (
 user_id TEXT PRIMARY KEY,identity_hash TEXT NOT NULL UNIQUE,
 approved BOOLEAN NOT NULL DEFAULT false,reason TEXT NOT NULL,
 reviewed_by TEXT NOT NULL,reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organizer_publications (
 event_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS organizer_publications_user_idx ON organizer_publications(user_id,published_at);
INSERT INTO organizer_publications(event_id,user_id,published_at)
 SELECT id::text,"createdBy"::text,COALESCE("createdAt",now()) FROM "Event" WHERE "isPublished"=true AND "createdBy" IS NOT NULL
 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS first_event_redemptions (
 user_id TEXT PRIMARY KEY,event_id TEXT NOT NULL UNIQUE,identity_hash TEXT NOT NULL UNIQUE,
 policy_version INTEGER NOT NULL,redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS first_event_audit (
 id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,user_id TEXT,
 details JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE "Withdrawal" ADD COLUMN IF NOT EXISTS waived_fee NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Withdrawal" ADD COLUMN IF NOT EXISTS waiver_event_id TEXT;
CREATE OR REPLACE FUNCTION gatewav_first_publication() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy first_event_policy%ROWTYPE; eligibility first_event_eligibility%ROWTYPE; previous_count INTEGER;
BEGIN
 IF NEW."isPublished" IS DISTINCT FROM true OR NEW."createdBy" IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('first-event:'||NEW."createdBy"::text));
 IF EXISTS(SELECT 1 FROM organizer_publications WHERE event_id=NEW.id::text) THEN RETURN NEW; END IF;
 SELECT count(*) INTO previous_count FROM organizer_publications WHERE user_id=NEW."createdBy"::text;
 INSERT INTO organizer_publications(event_id,user_id) VALUES(NEW.id::text,NEW."createdBy"::text) ON CONFLICT DO NOTHING;
 SELECT * INTO policy FROM first_event_policy WHERE id=1 FOR SHARE;
 SELECT * INTO eligibility FROM first_event_eligibility WHERE user_id=NEW."createdBy"::text FOR SHARE;
 IF previous_count=0 AND eligibility.approved AND policy.enabled AND now()>=policy.starts_at AND (policy.expires_at IS NULL OR now()<policy.expires_at) THEN
  INSERT INTO first_event_redemptions(user_id,event_id,identity_hash,policy_version)
   VALUES(NEW."createdBy"::text,NEW.id::text,eligibility.identity_hash,policy.version) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gatewav_first_publication_trigger ON "Event";
CREATE TRIGGER gatewav_first_publication_trigger AFTER INSERT OR UPDATE OF "isPublished","createdBy" ON "Event" FOR EACH ROW EXECUTE FUNCTION gatewav_first_publication();
COMMIT;
