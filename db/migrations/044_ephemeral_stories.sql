ALTER TABLE "MediaAsset"
  ADD COLUMN IF NOT EXISTS "mediaKind" TEXT NOT NULL DEFAULT 'photo'
    CHECK ("mediaKind" IN ('photo', 'story')),
  ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "MediaAsset_active_stories_idx"
  ON "MediaAsset" ("eventId", "createdAt" DESC)
  WHERE "mediaKind" = 'story' AND status = 'approved';
