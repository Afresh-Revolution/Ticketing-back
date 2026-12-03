import { createId, query, transaction } from '../../shared/config/db.js';
import { assertManager, audit, eventRole, httpError } from './access.js';
import { circleMember } from './community.js';

const OFFER_FLAG = 'CIRCLES_FUNDED_OFFERS_ENABLED';
const MAX_GROUP_SIZE = 100;
const MAX_AVAILABLE_SLOTS = 1000;

function assertEnabled() {
  if (process.env[OFFER_FLAG] !== 'true') {
    throw httpError(404, 'Group offers are not enabled.');
  }
}

function integer(value, label, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw httpError(400, `${label} must be a whole number between ${min} and ${max}.`);
  }
  return parsed;
}

function shapeOffer(row) {
  return {
    id: row.id,
    circleId: row.circleId,
    eventId: row.eventId,
    ticketTypeId: row.ticketTypeId,
    ticketTypeName: row.ticketTypeName,
    minimumGroupSize: Number(row.minimumGroupSize),
    maximumGroupSize: Number(row.maximumGroupSize),
    availableSlots: Number(row.availableSlots),
    discountType: row.discountType,
    discountValue: Number(row.discountValue),
    fundingSource: row.fundingSource,
    refundPolicy: row.refundPolicy,
    closesAt: row.closesAt,
    status: row.status,
    joinedCount: Number(row.joinedCount || 0),
    joined: row.viewerStatus === 'joined',
    isExpired: new Date(row.closesAt).getTime() <= Date.now(),
    createdAt: row.createdAt,
  };
}

async function loadOffer(offerId, lock = false) {
  const result = await query(
    `SELECT o.*, t.name AS "ticketTypeName"
     FROM "CircleGroupOffer" o
     JOIN "TicketType" t ON t.id::text = o."ticketTypeId"
     WHERE o.id = $1
     ${lock ? 'FOR UPDATE OF o' : ''}`,
    [String(offerId)],
  );
  const row = result.rows[0];
  if (!row) return null;
  const count = await query(
    `SELECT count(*)::int AS count FROM "CircleGroupOfferMember"
     WHERE "offerId"=$1 AND status='joined'`,
    [String(offerId)],
  );
  return { ...row, joinedCount: count.rows[0]?.count || 0 };
}

export async function listCircleGroupOffers(req, circleId) {
  assertEnabled();
  const { circle, userId } = await circleMember(req, circleId);
  const manager = circle.eventId ? await eventRole(req, circle.eventId) : { role: 'none' };
  const result = await query(
    `SELECT o.*, t.name AS "ticketTypeName",
            count(m."userId") FILTER (WHERE m.status = 'joined')::int AS "joinedCount",
            max(m.status) FILTER (WHERE m."userId"::text = $2) AS "viewerStatus"
     FROM "CircleGroupOffer" o
     JOIN "TicketType" t ON t.id::text = o."ticketTypeId"
     LEFT JOIN "CircleGroupOfferMember" m ON m."offerId" = o.id
     WHERE o."circleId" = $1
     GROUP BY o.id, t.name
     ORDER BY o."createdAt" DESC`,
    [String(circleId), String(userId)],
  );
  const ticketTypes = manager.role === 'owner' || manager.role === 'manager' || manager.role === 'superadmin'
    ? (await query(
      `SELECT id, name, price FROM "TicketType" WHERE "eventId"::text=$1 ORDER BY "createdAt" ASC`,
      [String(circle.eventId)],
    )).rows.map((row) => ({ id: String(row.id), name: row.name, price: Number(row.price) }))
    : [];
  return {
    offers: result.rows.map(shapeOffer),
    canManage: ['owner', 'manager', 'superadmin'].includes(manager.role),
    ticketTypes,
  };
}

export async function createCircleGroupOffer(req, circleId, body) {
  assertEnabled();
  const { circle, userId } = await circleMember(req, circleId);
  if (!circle.eventId) throw httpError(400, 'Link this circle to an event before creating an offer.');
  const { event } = await assertManager(req, circle.eventId);
  const minimumGroupSize = integer(body.minimumGroupSize, 'Minimum group size', 2, MAX_GROUP_SIZE);
  const maximumGroupSize = integer(body.maximumGroupSize, 'Maximum group size', minimumGroupSize, MAX_GROUP_SIZE);
  const availableSlots = integer(body.availableSlots, 'Available group slots', maximumGroupSize, MAX_AVAILABLE_SLOTS);
  const discountType = body.discountType === 'fixed' ? 'fixed' : body.discountType === 'percentage' ? 'percentage' : null;
  const discountValue = Number(body.discountValue);
  if (!discountType || !Number.isFinite(discountValue) || discountValue <= 0 ||
      (discountType === 'percentage' && discountValue > 100)) {
    throw httpError(400, 'Enter a valid percentage or fixed discount.');
  }
  const fundingSource = ['organizer_funded', 'group_funded'].includes(body.fundingSource)
    ? body.fundingSource
    : null;
  if (!fundingSource) throw httpError(400, 'Choose an approved funding source.');
  const refundPolicy = String(body.refundPolicy || '').trim();
  if (refundPolicy.length < 10 || refundPolicy.length > 2000) {
    throw httpError(400, 'Describe the refund policy in 10 to 2000 characters.');
  }
  const closesAt = new Date(body.closesAt);
  if (!Number.isFinite(closesAt.getTime()) || closesAt <= new Date()) {
    throw httpError(400, 'Choose a future offer deadline.');
  }
  const ticketType = await query(
    `SELECT id, price FROM "TicketType"
     WHERE id::text = $1 AND "eventId"::text = $2 LIMIT 1`,
    [String(body.ticketTypeId || ''), String(event.id)],
  );
  if (!ticketType.rows.length) throw httpError(400, 'Choose a ticket category from the linked event.');
  if (discountType === 'fixed' && discountValue > Number(ticketType.rows[0].price)) {
    throw httpError(400, 'The fixed discount cannot exceed the ticket price.');
  }
  const offerId = createId();
  await query(
    `INSERT INTO "CircleGroupOffer"
       (id, "circleId", "eventId", "ticketTypeId", "createdBy", "minimumGroupSize",
        "maximumGroupSize", "availableSlots", "discountType", "discountValue",
        "fundingSource", "refundPolicy", "closesAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [offerId, String(circleId), String(event.id), String(ticketType.rows[0].id), userId,
      minimumGroupSize, maximumGroupSize, availableSlots, discountType, discountValue,
      fundingSource, refundPolicy, closesAt.toISOString()],
  );
  await audit(userId, 'circle_group_offer_created', 'circle_group_offer', offerId, {
    circleId: String(circleId), eventId: String(event.id),
  });
  return shapeOffer(await loadOffer(offerId));
}

export async function joinCircleGroupOffer(req, circleId, offerId) {
  assertEnabled();
  const { userId } = await circleMember(req, circleId);
  return transaction(async () => {
    const offer = await loadOffer(offerId, true);
    if (!offer || String(offer.circleId) !== String(circleId)) throw httpError(404, 'Group offer not found.');
    if (offer.status === 'cancelled' || offer.status === 'expired') throw httpError(409, 'This offer is no longer available.');
    const membership = await query(
      `SELECT status FROM "CircleGroupOfferMember" WHERE "offerId"=$1 AND "userId"=$2`,
      [String(offerId), userId],
    );
    if (membership.rows[0]?.status === 'joined') {
      return shapeOffer({ ...offer, viewerStatus: 'joined' });
    }
    if (new Date(offer.closesAt) <= new Date()) {
      await query(`UPDATE "CircleGroupOffer" SET status='expired', "updatedAt"=NOW() WHERE id=$1`, [String(offerId)]);
      return shapeOffer({ ...offer, status: 'expired' });
    }
    if (Number(offer.joinedCount) >= Math.min(Number(offer.maximumGroupSize), Number(offer.availableSlots))) {
      throw httpError(409, 'This group offer has no remaining spaces.');
    }
    await query(
      `INSERT INTO "CircleGroupOfferMember" ("offerId", "userId", status)
       VALUES ($1,$2,'joined')
       ON CONFLICT ("offerId", "userId")
       DO UPDATE SET status='joined', "joinedAt"=NOW(), "updatedAt"=NOW()
       WHERE "CircleGroupOfferMember".status='cancelled'`,
      [String(offerId), userId],
    );
    const updated = await loadOffer(offerId);
    const status = Number(updated.joinedCount) >= Number(updated.minimumGroupSize)
      ? 'ready_for_purchase'
      : 'open';
    await query(`UPDATE "CircleGroupOffer" SET status=$2, "updatedAt"=NOW() WHERE id=$1`, [String(offerId), status]);
    return shapeOffer({ ...updated, status, viewerStatus: 'joined' });
  });
}

export async function leaveCircleGroupOffer(req, circleId, offerId) {
  assertEnabled();
  const { userId } = await circleMember(req, circleId);
  return transaction(async () => {
    const offer = await loadOffer(offerId, true);
    if (!offer || String(offer.circleId) !== String(circleId)) throw httpError(404, 'Group offer not found.');
    if (['cancelled', 'expired'].includes(offer.status)) throw httpError(409, 'This offer is no longer active.');
    await query(
      `UPDATE "CircleGroupOfferMember" SET status='cancelled', "updatedAt"=NOW()
       WHERE "offerId"=$1 AND "userId"=$2 AND status='joined'`,
      [String(offerId), userId],
    );
    const updated = await loadOffer(offerId);
    const status = Number(updated.joinedCount) >= Number(updated.minimumGroupSize)
      ? 'ready_for_purchase'
      : 'open';
    await query(`UPDATE "CircleGroupOffer" SET status=$2, "updatedAt"=NOW() WHERE id=$1`, [String(offerId), status]);
    return shapeOffer({ ...updated, status, viewerStatus: 'cancelled' });
  });
}

export async function cancelCircleGroupOffer(req, circleId, offerId) {
  assertEnabled();
  const { circle } = await circleMember(req, circleId);
  await assertManager(req, circle.eventId);
  const result = await query(
    `UPDATE "CircleGroupOffer" SET status='cancelled', "updatedAt"=NOW()
     WHERE id=$1 AND "circleId"=$2 AND status IN ('open', 'ready_for_purchase')
     RETURNING id`,
    [String(offerId), String(circleId)],
  );
  if (!result.rows.length) throw httpError(404, 'Active group offer not found.');
  return { id: String(offerId), status: 'cancelled' };
}
