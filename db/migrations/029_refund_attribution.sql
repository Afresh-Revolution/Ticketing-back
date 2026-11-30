BEGIN;
ALTER TABLE "CheckoutAttribution" ADD COLUMN IF NOT EXISTS policy_version TEXT;
ALTER TABLE "CheckoutAttribution" ADD COLUMN IF NOT EXISTS acquired_at TIMESTAMPTZ;
ALTER TABLE "CheckoutAttribution" ADD COLUMN IF NOT EXISTS acquisition_source TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE "CheckoutAttribution" ADD COLUMN IF NOT EXISTS checkout_channel TEXT NOT NULL DEFAULT 'unknown';
CREATE TABLE IF NOT EXISTS commission_ledger (
 id TEXT PRIMARY KEY,order_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('earned','reversed')),
 amount_minor BIGINT NOT NULL,reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),UNIQUE(order_id,kind)
);
CREATE TABLE IF NOT EXISTS whatsapp_daily_usage(day DATE PRIMARY KEY,attempts INTEGER NOT NULL DEFAULT 0);
CREATE OR REPLACE FUNCTION gatewav_revoke_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status IN ('refunded','cancelled','canceled','disputed','revoked') AND OLD.status IS DISTINCT FROM NEW.status THEN
  UPDATE admission_entitlements SET status='revoked' WHERE order_id=NEW.id;
  INSERT INTO commission_ledger(id,order_id,kind,amount_minor,reason)
   SELECT gen_random_uuid()::text,NEW.id,'reversed',-round("commissionAmount"::numeric*100)::bigint,NEW.status FROM "PromoterConversion" WHERE "orderId"=NEW.id ON CONFLICT DO NOTHING;
  UPDATE "PromoterConversion" SET status='reversed',"reversedReason"=NEW.status,"updatedAt"=now() WHERE "orderId"=NEW.id;
  UPDATE ticket_delivery_jobs SET status='cancelled' WHERE order_id=NEW.id AND status IN ('queued','retry');
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gatewav_revoke_admission ON "Order";
CREATE TRIGGER gatewav_revoke_admission AFTER UPDATE OF status ON "Order" FOR EACH ROW EXECUTE FUNCTION gatewav_revoke_admission();
COMMIT;
