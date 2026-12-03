CREATE TABLE IF NOT EXISTS "EventAgendaSession" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
  "sessionType" TEXT NOT NULL CHECK ("sessionType" IN ('talk', 'workshop', 'performance', 'break', 'competition', 'other')),
  stage TEXT NOT NULL DEFAULT '' CHECK (char_length(stage) <= 120),
  speaker TEXT NOT NULL DEFAULT '' CHECK (char_length(speaker) <= 160),
  "startsAt" TIMESTAMPTZ NOT NULL,
  "endsAt" TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ("endsAt" > "startsAt")
);

CREATE UNIQUE INDEX IF NOT EXISTS event_agenda_stage_start_idx
  ON "EventAgendaSession" ("eventId", "startsAt", stage)
  WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS event_agenda_event_start_idx
  ON "EventAgendaSession" ("eventId", "startsAt", stage);

CREATE TABLE IF NOT EXISTS "EventAgendaBookmark" (
  "sessionId" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("sessionId", "userId")
);

CREATE INDEX IF NOT EXISTS event_agenda_bookmark_user_idx
  ON "EventAgendaBookmark" ("userId", "createdAt" DESC);
