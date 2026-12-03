CREATE TABLE IF NOT EXISTS "SponsorBrand" (
  id TEXT PRIMARY KEY,
  "ownerUserId" INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  website TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "EventSponsorshipPackage" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  benefits JSONB NOT NULL DEFAULT '[]'::jsonb,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  "createdBy" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "EventSponsorshipApplication" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  "packageId" TEXT NOT NULL REFERENCES "EventSponsorshipPackage"(id),
  "brandId" TEXT NOT NULL REFERENCES "SponsorBrand"(id),
  proposal TEXT NOT NULL CHECK (char_length(proposal) BETWEEN 5 AND 3000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("packageId", "brandId")
);

CREATE TABLE IF NOT EXISTS "EventSponsorshipDeliverable" (
  id TEXT PRIMARY KEY,
  "applicationId" TEXT NOT NULL REFERENCES "EventSponsorshipApplication"(id) ON DELETE CASCADE,
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 2 AND 1000),
  "dueAt" TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'submitted', 'accepted', 'rejected')),
  "evidenceUrl" TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sponsorship_packages_event_status_idx
  ON "EventSponsorshipPackage" ("eventId", status);
CREATE INDEX IF NOT EXISTS sponsorship_applications_event_status_idx
  ON "EventSponsorshipApplication" ("eventId", status, "createdAt" DESC);
CREATE INDEX IF NOT EXISTS sponsorship_deliverables_application_idx
  ON "EventSponsorshipDeliverable" ("applicationId", status);
