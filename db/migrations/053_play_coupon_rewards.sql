BEGIN;

ALTER TABLE play_rewards
  ADD COLUMN IF NOT EXISTS fulfillment_data JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "Coupon"
  ADD COLUMN IF NOT EXISTS "eligibleUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "playRewardClaimId" TEXT REFERENCES play_reward_claims(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "Coupon_playRewardClaimId_unique"
  ON "Coupon" ("playRewardClaimId")
  WHERE "playRewardClaimId" IS NOT NULL;

COMMIT;
