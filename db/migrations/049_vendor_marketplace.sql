CREATE TABLE IF NOT EXISTS "VendorProfile" (
  id TEXT PRIMARY KEY,
  "userId" INTEGER NOT NULL UNIQUE,
  "businessName" TEXT NOT NULL CHECK (char_length("businessName") BETWEEN 2 AND 160),
  bio TEXT NOT NULL DEFAULT '' CHECK (char_length(bio) <= 4000),
  location TEXT NOT NULL DEFAULT '' CHECK (char_length(location) <= 160),
  categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  portfolio JSONB NOT NULL DEFAULT '[]'::jsonb,
  "verificationStatus" TEXT NOT NULL DEFAULT 'pending' CHECK ("verificationStatus" IN ('pending', 'verified', 'rejected')),
  "verifiedAt" TIMESTAMPTZ,
  "verifiedBy" INTEGER,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "VendorService" (
  id TEXT PRIMARY KEY,
  "vendorId" TEXT NOT NULL REFERENCES "VendorProfile"(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  category TEXT NOT NULL CHECK (char_length(category) BETWEEN 2 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  "priceFrom" NUMERIC(14,2) CHECK ("priceFrom" IS NULL OR "priceFrom" >= 0),
  "priceTo" NUMERIC(14,2) CHECK ("priceTo" IS NULL OR "priceTo" >= 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$'),
  availability TEXT NOT NULL DEFAULT '' CHECK (char_length(availability) <= 1000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'paused')),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ("priceFrom" IS NULL OR "priceTo" IS NULL OR "priceTo" >= "priceFrom")
);

CREATE TABLE IF NOT EXISTS "VendorQuoteRequest" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  "requesterUserId" INTEGER NOT NULL,
  "vendorId" TEXT NOT NULL REFERENCES "VendorProfile"(id),
  "serviceId" TEXT NOT NULL REFERENCES "VendorService"(id),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 5 AND 2000),
  "budgetAmount" NUMERIC(14,2) CHECK ("budgetAmount" IS NULL OR "budgetAmount" > 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'proposed', 'accepted', 'declined', 'cancelled')),
  "quoteAmount" NUMERIC(14,2) CHECK ("quoteAmount" IS NULL OR "quoteAmount" > 0),
  response TEXT NOT NULL DEFAULT '' CHECK (char_length(response) <= 2000),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS vendor_profile_discovery_idx
  ON "VendorProfile" ("verificationStatus", "businessName");
CREATE INDEX IF NOT EXISTS vendor_service_discovery_idx
  ON "VendorService" (category, status);
CREATE INDEX IF NOT EXISTS vendor_quote_vendor_status_idx
  ON "VendorQuoteRequest" ("vendorId", status, "createdAt" DESC);
CREATE INDEX IF NOT EXISTS vendor_quote_requester_idx
  ON "VendorQuoteRequest" ("requesterUserId", "createdAt" DESC);
