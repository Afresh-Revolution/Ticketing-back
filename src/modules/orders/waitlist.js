import { query, createId, transaction } from '../../shared/config/db.js';
import { assertManager, httpError, userIdOf } from '../gatewav2/access.js';

function requireUser(req) {
  const userId = userIdOf(req);
  if (userId == null) throw httpError(401, 'Sign in to join the ticket waitlist');
  return String(userId);
}

export async function joinTicketWaitlist(req, ticketTypeId) {
  const userId = requireUser(req);
  return transaction(async () => {
    const inventory = (await query(
      `SELECT tt.id, tt."eventId", tt.name, tt.quantity, e."isPublished", e."listingStatus",
         COALESCE((
           SELECT SUM(oi.quantity) FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
           WHERE oi."ticketTypeId" = tt.id
             AND o.status IN ('paid', 'completed', 'success', 'changed', 'true')
         ), 0)::int
         + COALESCE((
           SELECT SUM(w.quantity) FROM "WalkInSale" w
           WHERE w."eventId" = tt."eventId" AND w."ticketType" = tt.name AND w.status = 'paid'
         ), 0)::int AS sold
       FROM "TicketType" tt JOIN "Event" e ON e.id = tt."eventId"
       WHERE tt.id = $1
         AND COALESCE(to_jsonb(e)->>'visibility', 'public') NOT IN ('private', 'invite_only', 'circle')
       FOR UPDATE OF tt`,
      [String(ticketTypeId)],
    )).rows[0];
    if (!inventory || inventory.isPublished !== true || ['draft', 'unpublished'].includes(inventory.listingStatus)) {
      throw httpError(404, 'Ticket type not found');
    }
    if (Number(inventory.sold) < Number(inventory.quantity)) {
      throw httpError(409, 'This ticket type is not sold out');
    }
    const alreadyOwns = (await query(
      `SELECT 1 FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
       WHERE oi."ticketTypeId" = $1 AND o."userId"::text = $2
         AND o.status IN ('paid', 'completed', 'success', 'changed', 'true')
       LIMIT 1`,
      [String(ticketTypeId), userId],
    )).rows.length > 0;
    if (alreadyOwns) throw httpError(409, 'You already have this ticket type');

    const entry = (await query(
      `INSERT INTO "TicketWaitlist" (id, "ticketTypeId", "eventId", "userId", status)
       VALUES ($1, $2, $3, $4, 'active')
       ON CONFLICT ("ticketTypeId", "userId") DO UPDATE
       SET status = 'active', "updatedAt" = NOW()
       RETURNING id`,
      [createId(), String(ticketTypeId), String(inventory.eventId), userId],
    )).rows[0];
    return { joined: true, waitlistId: entry.id };
  });
}

export async function leaveTicketWaitlist(req, ticketTypeId) {
  const userId = requireUser(req);
  const result = await query(
    `UPDATE "TicketWaitlist" SET status = 'cancelled', "updatedAt" = NOW()
     WHERE "ticketTypeId" = $1 AND "userId" = $2 AND status = 'active'
     RETURNING id`,
    [String(ticketTypeId), userId],
  );
  return { joined: false, removed: result.rows.length > 0 };
}

export async function ticketWaitlistStatus(req, ticketTypeId) {
  const userId = requireUser(req);
  const result = await query(
    `SELECT status = 'active' AS joined FROM "TicketWaitlist"
     WHERE "ticketTypeId" = $1 AND "userId" = $2 LIMIT 1`,
    [String(ticketTypeId), userId],
  );
  return { joined: result.rows[0]?.joined === true };
}

export async function ticketWaitlistSummary(req, eventId) {
  await assertManager(req, eventId);
  const result = await query(
    `SELECT w."ticketTypeId", tt.name AS "ticketTypeName", COUNT(*)::int AS "waitingCount",
       MIN(w."createdAt") AS "oldestEntryAt"
     FROM "TicketWaitlist" w JOIN "TicketType" tt ON tt.id = w."ticketTypeId"
     WHERE w."eventId" = $1 AND w.status = 'active'
     GROUP BY w."ticketTypeId", tt.name ORDER BY "oldestEntryAt"`,
    [String(eventId)],
  );
  return result.rows || [];
}
