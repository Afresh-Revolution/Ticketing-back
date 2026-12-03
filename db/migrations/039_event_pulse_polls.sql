BEGIN;
CREATE TABLE IF NOT EXISTS event_pulse_polls (
 id TEXT PRIMARY KEY,
 event_id TEXT NOT NULL REFERENCES "Event"(id) ON DELETE CASCADE,
 created_by TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 question VARCHAR(240) NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 closes_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(char_length(btrim(question)) BETWEEN 5 AND 240)
);
CREATE INDEX IF NOT EXISTS event_pulse_polls_feed_idx
 ON event_pulse_polls(event_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS event_pulse_poll_options (
 id TEXT PRIMARY KEY,
 poll_id TEXT NOT NULL REFERENCES event_pulse_polls(id) ON DELETE CASCADE,
 label VARCHAR(160) NOT NULL,
 position SMALLINT NOT NULL,
 UNIQUE(poll_id,id),
 UNIQUE(poll_id,position),
 CHECK(char_length(btrim(label)) BETWEEN 1 AND 160)
);

CREATE TABLE IF NOT EXISTS event_pulse_poll_votes (
 poll_id TEXT NOT NULL REFERENCES event_pulse_polls(id) ON DELETE CASCADE,
 option_id TEXT NOT NULL,
 user_id TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(poll_id,user_id),
 FOREIGN KEY(poll_id,option_id) REFERENCES event_pulse_poll_options(poll_id,id) ON DELETE CASCADE
);
COMMIT;
