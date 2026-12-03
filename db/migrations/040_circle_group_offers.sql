BEGIN;

CREATE TABLE IF NOT EXISTS "CircleGroupOffer" (
  id TEXT PRIMARY KEY,
  "circleId" TEXT NOT NULL REFERENCES "Circle"(id) ON DELETE CASCADE,
  "eventId" TEXT NOT NULL REFERENCES "Event"(id) ON DELETE CASCADE,
  "ticketTypeId" TEXT NOT NULL REFERENCES "TicketType"(id) ON DELETE CASCADE,
  "createdBy" INTEGER NOT NULL,
  "minimumGroupSize" INTEGER NOT NULL CHECK ("minimumGroupSize" >= 2),
  "maximumGroupSize" INTEGER NOT NULL CHECK ("maximumGroupSize" >= "minimumGroupSize"),
  "availableSlots" INTEGER NOT NULL CHECK ("availableSlots" >= "maximumGroupSize"),
  "discountType" TEXT NOT NULL CHECK ("discountType" IN ('percentage', 'fixed')),
  "discountValue" NUMERIC(12,2) NOT NULL CHECK ("discountValue" > 0),
  "fundingSource" TEXT NOT NULL CHECK ("fundingSource" IN ('organizer_funded', 'group_funded')),
  "refundPolicy" TEXT NOT NULL,
  "closesAt" TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'ready_for_purchase', 'cancelled', 'expired')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "CircleGroupOffer_circle_status_idx"
  ON "CircleGroupOffer" ("circleId", status, "closesAt");

CREATE TABLE IF NOT EXISTS "CircleGroupOfferMember" (
  "offerId" TEXT NOT NULL REFERENCES "CircleGroupOffer"(id) ON DELETE CASCADE,
  "userId" INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'joined' CHECK (status IN ('joined', 'cancelled')),
  "joinedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("offerId", "userId")
);

CREATE INDEX IF NOT EXISTS "CircleGroupOfferMember_offer_status_idx"
  ON "CircleGroupOfferMember" ("offerId", status);

COMMIT;
