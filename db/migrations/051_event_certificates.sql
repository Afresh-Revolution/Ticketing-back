CREATE TABLE IF NOT EXISTS "EventCertificateTemplate" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  issuer TEXT NOT NULL CHECK (char_length(issuer) BETWEEN 2 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  "createdBy" INTEGER NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "EventCertificate" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "verificationId" TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  issuer TEXT NOT NULL,
  "recipientName" TEXT NOT NULL,
  "issuedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "revokedAt" TIMESTAMPTZ,
  "revocationReason" TEXT NOT NULL DEFAULT '',
  UNIQUE ("eventId", "userId")
);

CREATE INDEX IF NOT EXISTS event_certificate_user_idx
  ON "EventCertificate" ("userId", "issuedAt" DESC);
