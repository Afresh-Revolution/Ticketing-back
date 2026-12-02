BEGIN;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS processing_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK(processing_fee_minor>=0 AND processing_fee_minor<amount_minor);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS fee_policy TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS processing_fee_paid_minor BIGINT NOT NULL DEFAULT 0 CHECK(processing_fee_paid_minor>=0);
CREATE OR REPLACE FUNCTION gatewav_inventory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_event TEXT; tier RECORD; used_count BIGINT;
BEGIN
 IF TG_TABLE_NAME='Order' THEN
   IF NEW.status NOT IN ('paid','completed','success','changed','true','pending','partially_paid') THEN RETURN NEW; END IF;
   IF NEW.status IN ('pending','partially_paid') AND (NEW.hold_expires_at IS NULL OR NEW.hold_expires_at<=now()) THEN RETURN NEW; END IF;
   target_event:=NEW."eventId";
   IF NEW.status='paid' AND NEW.access_token_hash IS NOT NULL AND NEW."totalAmount">0 AND
     COALESCE((SELECT SUM(amount_minor-processing_fee_minor) FROM payment_attempts WHERE order_id=NEW.id AND status='success'),0)<round(NEW."totalAmount"::numeric*100) THEN
       RAISE EXCEPTION 'Full verified payment is required' USING ERRCODE='23514';
   END IF;
 ELSIF TG_TABLE_NAME='OrderItem' THEN
   SELECT "eventId" INTO target_event FROM "Order" WHERE id=NEW."orderId";
 ELSE
   target_event:=NEW."eventId";
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inventory:'||target_event,0));
 FOR tier IN SELECT * FROM "TicketType" WHERE "eventId"=target_event LOOP
   SELECT COALESCE(SUM(i.quantity),0) INTO used_count FROM "OrderItem" i JOIN "Order" o ON o.id=i."orderId"
   WHERE i."ticketTypeId"=tier.id AND (o.status IN ('paid','completed','success','changed','true') OR
     (o.status IN ('pending','partially_paid') AND o.hold_expires_at>now()));
   used_count:=used_count+COALESCE((SELECT SUM(quantity) FROM "WalkInSale" WHERE "eventId"=target_event AND "ticketType"=tier.name AND status='paid'),0);
   IF used_count>tier.quantity THEN RAISE EXCEPTION 'Ticket capacity exceeded for %',tier.name USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
COMMIT;
