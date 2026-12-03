CREATE TABLE IF NOT EXISTS "SocialFollow" (
  id TEXT PRIMARY KEY,
  "userId" INTEGER NOT NULL,
  "entityType" TEXT NOT NULL CHECK ("entityType" IN ('performer', 'venue', 'category')),
  "entityKey" TEXT NOT NULL,
  "entityName" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("userId", "entityType", "entityKey")
);

CREATE INDEX IF NOT EXISTS "SocialFollow_user_created_idx"
  ON "SocialFollow" ("userId", "createdAt" DESC);
