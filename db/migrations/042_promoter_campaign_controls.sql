ALTER TABLE "PromoterCampaign"
  ADD COLUMN IF NOT EXISTS "budgetAmount" INTEGER,
  ADD COLUMN IF NOT EXISTS "budgetSpent" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "eligibleTicketTypeIds" JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PromoterCampaign_budgetAmount_nonnegative'
      AND conrelid = '"PromoterCampaign"'::regclass
  ) THEN
    ALTER TABLE "PromoterCampaign"
      ADD CONSTRAINT "PromoterCampaign_budgetAmount_nonnegative"
      CHECK ("budgetAmount" IS NULL OR "budgetAmount" > 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PromoterCampaign_budgetSpent_nonnegative'
      AND conrelid = '"PromoterCampaign"'::regclass
  ) THEN
    ALTER TABLE "PromoterCampaign"
      ADD CONSTRAINT "PromoterCampaign_budgetSpent_nonnegative"
      CHECK ("budgetSpent" >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PromoterCampaign_eligibleTicketTypeIds_array'
      AND conrelid = '"PromoterCampaign"'::regclass
  ) THEN
    ALTER TABLE "PromoterCampaign"
      ADD CONSTRAINT "PromoterCampaign_eligibleTicketTypeIds_array"
      CHECK (jsonb_typeof("eligibleTicketTypeIds") = 'array');
  END IF;
END $$;
