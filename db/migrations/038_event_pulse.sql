BEGIN;
CREATE TABLE IF NOT EXISTS event_pulse_announcements (
 id TEXT PRIMARY KEY,
 event_id TEXT NOT NULL REFERENCES "Event"(id) ON DELETE CASCADE,
 created_by TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 title VARCHAR(160) NOT NULL,
 body TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'update' CHECK(kind IN ('update','logistics')),
 status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','archived')),
 expires_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(char_length(btrim(title)) BETWEEN 1 AND 160),
 CHECK(char_length(btrim(body)) BETWEEN 1 AND 2000)
);
CREATE INDEX IF NOT EXISTS event_pulse_announcements_feed_idx
 ON event_pulse_announcements(event_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS event_pulse_questions (
 id TEXT PRIMARY KEY,
 event_id TEXT NOT NULL REFERENCES "Event"(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 moderated_by TEXT REFERENCES "User"(id) ON DELETE SET NULL,
 moderated_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(char_length(btrim(body)) BETWEEN 5 AND 500)
);
CREATE INDEX IF NOT EXISTS event_pulse_questions_feed_idx
 ON event_pulse_questions(event_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS event_pulse_question_votes (
 question_id TEXT NOT NULL REFERENCES event_pulse_questions(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(question_id,user_id)
);
COMMIT;
