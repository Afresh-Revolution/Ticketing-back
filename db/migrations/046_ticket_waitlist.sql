CREATE TABLE IF NOT EXISTS "TicketWaitlist" (
  id TEXT PRIMARY KEY,
  "ticketTypeId" TEXT NOT NULL REFERENCES "TicketType"(id) ON DELETE CASCADE,
  "eventId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("ticketTypeId", "userId")
);

CREATE INDEX IF NOT EXISTS "TicketWaitlist_event_queue_idx"
  ON "TicketWaitlist" ("eventId", "ticketTypeId", "createdAt")
  WHERE status = 'active';
