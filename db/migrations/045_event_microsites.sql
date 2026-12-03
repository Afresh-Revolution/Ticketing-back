CREATE TABLE IF NOT EXISTS "EventMicrosite" (
  "eventId" TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT,
  description TEXT,
  "coverImage" TEXT,
  "themeColor" TEXT NOT NULL DEFAULT '#1f7a5a' CHECK ("themeColor" ~ '^#[0-9A-Fa-f]{6}$'),
  faqs JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(faqs) = 'array'),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
