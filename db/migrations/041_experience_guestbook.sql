BEGIN;

CREATE TABLE IF NOT EXISTS "ExperienceGuestbook" (
  id TEXT PRIMARY KEY,
  "planId" TEXT NOT NULL REFERENCES "Plan"(id) ON DELETE CASCADE,
  "circleId" TEXT,
  "userId" INTEGER NOT NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  "moderatedBy" INTEGER,
  "moderatedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "ExperienceGuestbook_plan_status_created_idx"
  ON "ExperienceGuestbook" ("planId", status, "createdAt");

COMMIT;
