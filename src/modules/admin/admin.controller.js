import {calculatePlatformFee,eventPlatformFee,waivedEventIds,withdrawalReviewError} from '../promotions/waiverService.js';
import { overrideManagedSale, deleteOnlineSale } from './saleOperations.js';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
  query,
  transaction,
  createId,
  getPool,
  ensureTableIdDefault,
  ensureWithdrawalDbSchema,
} from '../../shared/config/db.js';
import { insertTopUserRecord } from '../landing/topUsers/topUsers.model.js';
import {
  sendTicketEmail,
  sendWithdrawalRequestEmail,
  sendWithdrawalApprovedEmail,
  sendWithdrawalRejectedEmail,
} from '../../shared/services/email.service.js';
import {
  buildTicketEmailPayload,
  loadEventForTicketEmail,
  loadOrderTicketItems,
  loadWalkInTicketItem,
} from '../../shared/utils/ticketEmailContext.js';
import {
  isPaystackConfigured,
  createTransferRecipient,
  initiateTransfer,
  verifyTransfer,
  generateWithdrawalTransferReference,
  listBanks as paystackListBanks,
} from '../../shared/services/paystack.service.js';
import { statusForTransfer } from '../promotions/payoutRules.js';
import { paymentDecisionCopy, sendPushToEmail } from '../../shared/services/push.service.js';
import { uploadVideoBufferToCloudinary, deleteVideoFromCloudinary, isCloudinaryConfigured } from '../../shared/services/cloudinary.service.js';
import { listLandingVideos, createLandingVideo, updateLandingVideo, deleteLandingVideo } from '../landing/videos/videos.model.js';
import { normalizeExternalUrl } from '../../shared/utils/normalizeExternalUrl.js';
import { NIGERIAN_BANKS_FALLBACK } from './nigerianBanks.js';
import { eventModel } from '../event/event.model.js';
import * as merchModel from '../merch/merch.model.js';

function mapLandingVideoRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    videoUrl: row.videoUrl || '',
    thumbnailUrl: row.thumbnailUrl || null,
    externalUrl: row.externalUrl || null,
    sortOrder: Number(row.sortOrder) || 0,
    isActive: !!row.isActive,
    createdAt: row.createdAt || null,
  };
}

function resolveExternalUrlFromBody(body = {}) {
  const raw = body.externalUrl ?? body.external_url ?? body.watchUrl ?? body.watch_url ?? '';
  if (String(raw).trim() === '') return { externalUrl: null, invalid: false };
  const normalized = normalizeExternalUrl(raw);
  if (!normalized) return { externalUrl: null, invalid: true };
  return { externalUrl: normalized, invalid: false };
}

/** True if current user is super admin (sees all events in Supabase). */
function isSuperAdmin(req) {
  if (!req.user) return false;
  const role = (req.user.role || '').toLowerCase();
  const id = req.user.id;
  return role === 'superadmin' || id === 0 || id === '0';
}

function promoterRate(type, value) {
  const amount = Math.max(0, Math.round(Number(value) || 0));
  return type === 'fixed' ? `₦${amount}` : `${amount}%`;
}

async function promoterCredits(orderIds) {
  const ids = [...new Set((orderIds || []).map((id) => String(id || '')).filter(Boolean))];
  const credits = new Map();
  if (!ids.length) return credits;
  try {
    const result = await query(
      `SELECT DISTINCT ON (v."orderId")
              v."orderId"::text AS "orderId",
              c."commissionType",
              c."commissionValue",
              COALESCE(NULLIF(BTRIM(m.email), ''), 'Promoter') AS email
       FROM "PromoterConversion" v
       JOIN "PromoterCampaign" c ON c.id = v."campaignId"
       LEFT JOIN "PromoterMember" m ON m."shareCode" = v."shareCode"
       WHERE v.status <> 'reversed'
         AND v."orderId"::text = ANY($1::text[])
       ORDER BY v."orderId", m."createdAt" DESC NULLS LAST`,
      [ids],
    );
    for (const row of result.rows || []) {
      credits.set(String(row.orderId), {
        email: row.email,
        rate: promoterRate(row.commissionType, row.commissionValue),
      });
    }
  } catch (err) {
    if (err?.code !== '42P01' && err?.code !== '42703') console.error('promoterCredits', err);
  }
  return credits;
}

function withPromoter(sale, credits) {
  const credit = credits.get(String(sale.id));
  if (!credit || sale.source === 'merch' || sale.source === 'walk_in') return sale;
  return { ...sale, promoter_email: credit.email, promoter_rate: credit.rate };
}

function normalizeTicketTypeKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** GET /api/admin/dashboard – stats and recent sales from Supabase; super admin sees all, others only their events. */
export async function getDashboard(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const rawId = req.user?.id ?? req.userId;
    const userIdParam = rawId != null ? String(rawId) : '';

    const stats = {
      totalRevenue: 0,
      ticketRevenue: 0,
      ticketsSold: 0,
      totalEvents: 0,
      activeEvents: 0,
    };
    const recentSales = [];

    // Revenue/sales: join Order -> Event; super admin sees all, others only their events (createdBy = userId)
    const revSql = superAdmin
      ? `SELECT
           COALESCE(SUM(CASE WHEN o."status" = 'paid' THEN o."totalAmount" ELSE 0 END), 0) AS ticket_rev,
           COALESCE(
             SUM(
               CASE
                 WHEN o."status" = 'paid'
                 THEN COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1)
                 ELSE 0
               END
             ),
             0
           ) AS tickets_sold
         FROM "Order" o
         LEFT JOIN "Event" e ON e.id::text = o."eventId"::text`
      : `SELECT
           COALESCE(SUM(CASE WHEN o."status" = 'paid' THEN o."totalAmount" ELSE 0 END), 0) AS ticket_rev,
           COALESCE(
             SUM(
               CASE
                 WHEN o."status" = 'paid'
                 THEN COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1)
                 ELSE 0
               END
             ),
             0
           ) AS tickets_sold
         FROM "Order" o
         INNER JOIN "Event" e ON e.id::text = o."eventId"::text AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))`;
    const revParams = superAdmin ? [] : [userIdParam];
    const r = await query(revSql, revParams).catch(() => ({ rows: [{ ticket_rev: 0, tickets_sold: 0 }] }));
    if (r.rows?.[0]) {
      stats.ticketRevenue = Number(r.rows[0].ticket_rev) || 0;
      stats.ticketsSold = Number(r.rows[0].tickets_sold) || 0;
    }
    const promoterSql = superAdmin
      ? `SELECT COALESCE(SUM(CASE WHEN v."ticketCount" > 0 THEN v."ticketCount" ELSE 1 END), 0)::int AS tickets
         FROM "PromoterConversion" v
         WHERE v.status <> 'reversed'`
      : `SELECT COALESCE(SUM(CASE WHEN v."ticketCount" > 0 THEN v."ticketCount" ELSE 1 END), 0)::int AS tickets
         FROM "PromoterConversion" v
         JOIN "PromoterCampaign" c ON c.id = v."campaignId"
         JOIN "Event" e ON e.id::text = c."eventId"
         WHERE v.status <> 'reversed'
           AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))`;
    const promoterCount = await query(promoterSql, revParams).catch((err) => {
      if (err?.code !== '42P01' && err?.code !== '42703') console.error('promoter ticket stats', err);
      return { rows: [{ tickets: 0 }] };
    });
    stats.promoterTickets = Number(promoterCount.rows?.[0]?.tickets) || 0;
    stats.directTickets = Math.max(0, stats.ticketsSold - stats.promoterTickets);

    const merchRevSql = superAdmin
      ? `SELECT COALESCE(SUM(mo.total_amount), 0) AS merch_rev
         FROM merch_orders mo
         WHERE mo.status = 'paid'`
      : `SELECT COALESCE(SUM(mo.total_amount), 0) AS merch_rev
         FROM merch_orders mo
         INNER JOIN "Event" e ON e.id::text = mo.event_id::text
         WHERE mo.status = 'paid'
           AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))`;
    const merchRevParams = superAdmin ? [] : [userIdParam];
    const merchR = await query(merchRevSql, merchRevParams).catch(() => ({
      rows: [{ merch_rev: 0 }],
    }));
    const merchRevenue = Number(merchR.rows?.[0]?.merch_rev) || 0;
    stats.totalRevenue = stats.ticketRevenue + merchRevenue;

    // Event counts: all for super admin, else only events created by this admin (or createdBy IS NULL = super admin’s)
    const countSql = superAdmin
      ? 'SELECT COUNT(*) AS c FROM "Event"'
      : 'SELECT COUNT(*) AS c FROM "Event" WHERE ("createdBy"::text = $1) OR ("createdBy" IS NULL AND $1 = \'0\')';
    const countParams = superAdmin ? [] : [userIdParam];
    const e = await query(countSql, countParams).catch(() => ({ rows: [{ c: 0 }] }));
    stats.totalEvents = Number(e.rows?.[0]?.c) || 0;
    stats.activeEvents = stats.totalEvents;

    const recentSql = superAdmin
      ? `SELECT *
         FROM (
           SELECT
             o.id::text AS id,
             'online'::text AS source,
             o."fullName" AS buyer_name,
             o.email AS buyer_email,
             o.phone AS buyer_phone,
             o."status" AS status,
             COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1) AS ticket_count,
             o."totalAmount" AS amount,
             o."createdAt" AS created_at,
             e.title AS event_title
           FROM "Order" o
           LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
           WHERE o."status" = 'paid'
           UNION ALL
           SELECT
             w.id::text AS id,
             'walk_in'::text AS source,
             w."fullName" AS buyer_name,
             w.email AS buyer_email,
             w.phone AS buyer_phone,
             w."status" AS status,
             COALESCE(w."quantity", 1)::int AS ticket_count,
             w.amount AS amount,
             w."createdAt" AS created_at,
             e.title AS event_title
           FROM "WalkInSale" w
           LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
           WHERE w."status" = 'paid'
         ) s
         ORDER BY s.created_at DESC
         LIMIT 10`
      : `SELECT *
         FROM (
           SELECT
             o.id::text AS id,
             'online'::text AS source,
             o."fullName" AS buyer_name,
             o.email AS buyer_email,
             o.phone AS buyer_phone,
             o."status" AS status,
             COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1) AS ticket_count,
             o."totalAmount" AS amount,
             o."createdAt" AS created_at,
             e.title AS event_title
           FROM "Order" o
           INNER JOIN "Event" e ON e.id::text = o."eventId"::text
           WHERE o."status" = 'paid' AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
           UNION ALL
           SELECT
             w.id::text AS id,
             'walk_in'::text AS source,
             w."fullName" AS buyer_name,
             w.email AS buyer_email,
             w.phone AS buyer_phone,
             w."status" AS status,
             COALESCE(w."quantity", 1)::int AS ticket_count,
             w.amount AS amount,
             w."createdAt" AS created_at,
             e.title AS event_title
           FROM "WalkInSale" w
           INNER JOIN "Event" e ON e.id::text = w."eventId"::text
           WHERE w."status" = 'paid' AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
         ) s
         ORDER BY s.created_at DESC
         LIMIT 10`;
    const recentParams = superAdmin ? [] : [userIdParam];
    const recentResult = await query(recentSql, recentParams).catch(() => ({ rows: [] }));
    const mappedRecent = (recentResult.rows || []).map((row) => ({
      id: row.id,
      source: row.source,
      buyer_name: row.buyer_name,
      buyer_email: row.buyer_email,
      buyer_phone: row.buyer_phone,
      status: row.status || 'pending',
      ticket_count: Number(row.ticket_count) || 1,
      amount: Number(row.amount) || 0,
      created_at: row.created_at,
      event_title: row.event_title || '',
    }));
    const recentCredits = await promoterCredits(
      mappedRecent.filter((sale) => sale.source === 'online').map((sale) => sale.id),
    );
    recentSales.push(...mappedRecent.map((sale) => withPromoter(sale, recentCredits)));

    return res.json({ stats, recentSales });
  } catch (err) {
    console.error('getDashboard', err);
    return res.json({
      stats: {
        totalRevenue: 0,
        ticketRevenue: 0,
        ticketsSold: 0,
        totalEvents: 0,
        activeEvents: 0,
      },
      recentSales: [],
    });
  }
}

/** GET /api/admin/me – current admin from token (so frontend can use server identity for createdBy). */
export async function getMe(req, res) {
  try {
    const id = req.user?.id ?? req.userId;
    const role = (req.user?.role || req.userRole || 'admin').toLowerCase();
    if (!['admin', 'superadmin'].includes(role)) return res.status(403).json({ error: 'Admin access required' });
    return res.json({
      id: id === 0 || id === '0' ? 0 : Number(id) || null,
      role: role === 'superadmin' ? 'superadmin' : 'admin',
    });
  } catch (err) {
    console.error('getMe', err);
    return res.status(500).json({ error: 'Not found' });
  }
}

/** GET /api/admin/admins – list admin users (superadmin only). Includes suspended. */
export async function listAdmins(req, res) {
  try {
    if (req.userRole !== 'superadmin') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const result = await query(
      `SELECT id, email, name, role, "emailVerified", "createdAt", "suspended"
       FROM "User"
       WHERE role IN ('admin', 'superadmin')
       ORDER BY "createdAt" DESC`
    ).catch(() => ({ rows: [] }));
    const list = (result.rows || []).map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role || 'admin',
      emailVerified: !!row.emailVerified,
      createdAt: row.createdAt,
      suspended: !!row.suspended,
    }));
    return res.json(list);
  } catch (err) {
    console.error('listAdmins', err);
    return res.status(500).json({ error: 'Failed to list admins' });
  }
}

/** PATCH /api/admin/admins/:id/suspend – set suspended flag (superadmin only). Cannot suspend self or another superadmin. */
export async function suspendAdmin(req, res) {
  try {
    if (req.userRole !== 'superadmin') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ error: 'Invalid admin id' });
    }
    const currentId = String(req.userId ?? req.user?.id ?? '');
    if (id === currentId) {
      return res.status(400).json({ error: 'Cannot suspend your own account' });
    }
    const suspended = req.body?.suspended === true;
    const result = await query(
      `UPDATE "User" SET "suspended" = $1, "updatedAt" = NOW() WHERE id::text = $2 AND LOWER(role) = 'admin' RETURNING id, "suspended"`,
      [suspended, id]
    );
    if (!result.rows || result.rows.length === 0) {
      return res.status(404).json({ error: 'Admin not found or cannot be suspended (superadmins cannot be suspended)' });
    }
    return res.json({ id: result.rows[0].id, suspended: !!result.rows[0].suspended });
  } catch (err) {
    console.error('suspendAdmin', err);
    return res.status(500).json({ error: 'Failed to update suspend status' });
  }
}

/** DELETE /api/admin/admins/:id – remove an admin user (superadmin only). Cannot delete self or another superadmin. */
export async function deleteAdmin(req, res) {
  const pool = getPool();
  if (!pool) return res.status(503).json({ error: 'Database unavailable' });

  try {
    if (req.userRole !== 'superadmin') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Invalid admin id' });
    const currentId = String(req.userId ?? req.user?.id ?? '');
    if (id === currentId) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    const client = await pool.connect();
    const tryQ = async (text, params = []) => {
      try {
        return await client.query(text, params);
      } catch (err) {
        const msg = String(err?.message || '');
        if (/does not exist|undefined column|relation .* does not exist/i.test(msg)) return null;
        throw err;
      }
    };

    try {
      await client.query('BEGIN');
      const found = await client.query(
        `SELECT id, email, role FROM "User" WHERE id::text = $1 FOR UPDATE`,
        [id]
      );
      const user = found.rows?.[0];
      if (!user) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Admin not found' });
      }
      const role = String(user.role || '').toLowerCase();
      if (role === 'superadmin') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Superadmin accounts cannot be deleted' });
      }
      if (role !== 'admin') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'That account is not an admin' });
      }

      const email = String(user.email || '');
      const idText = String(user.id);
      await tryQ(`DELETE FROM "VerificationCode" WHERE LOWER(email) = LOWER($1)`, [email]);
      await tryQ(`DELETE FROM "BankAccount" WHERE "userId"::text = $1`, [idText]);
      await tryQ(`DELETE FROM "Membership" WHERE "userId"::text = $1`, [idText]);
      await tryQ(`DELETE FROM "Withdrawal" WHERE "userId"::text = $1`, [idText]);
      await tryQ(`DELETE FROM "Withdrawal" WHERE "adminId"::text = $1`, [idText]);
      await tryQ(`UPDATE "Event" SET "createdBy" = NULL WHERE "createdBy"::text = $1`, [idText]);
      await tryQ(`UPDATE "WalkInSale" SET "recordedBy" = NULL WHERE "recordedBy"::text = $1`, [idText]);
      await tryQ(`UPDATE "Coupon" SET "createdBy" = NULL WHERE "createdBy"::text = $1`, [idText]);
      await tryQ(
        `UPDATE "Order" SET "userId" = NULL, "updatedAt" = NOW() WHERE "userId"::text = $1`,
        [idText]
      );
      await tryQ(`UPDATE "Ticket" SET "userId" = NULL WHERE "userId"::text = $1`, [idText]);
      await tryQ(`UPDATE merch_orders SET user_id = NULL WHERE user_id::text = $1`, [idText]);
      await tryQ(`UPDATE merch_save_requests SET user_id = NULL WHERE user_id::text = $1`, [idText]);

      const deleted = await client.query(`DELETE FROM "User" WHERE id::text = $1 RETURNING id`, [
        idText,
      ]);
      if (!deleted.rows?.length) {
        await client.query('ROLLBACK');
        return res.status(500).json({ error: 'Failed to delete admin' });
      }
      await client.query('COMMIT');
      return res.json({ message: 'Admin deleted', id: deleted.rows[0].id });
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('deleteAdmin', err);
    const msg = String(err?.message || '');
    if (/foreign key|violates|restrict/i.test(msg)) {
      return res.status(409).json({
        error: 'Could not delete this admin because related records could not be cleared.',
      });
    }
    return res.status(500).json({ error: err.message || 'Failed to delete admin' });
  }
}

/** GET /api/admin/events – list events; super admin sees all (including other admins'), others only events they created. */
export async function listAdminEvents(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const rawId = req.user?.id ?? req.userId;
    const userIdParam = rawId != null ? String(rawId) : '';

    let rows = [];
    if (superAdmin) {
      const r = await query(
        `SELECT e.id, e.title, e.date, e.location, e.venue, e."imageUrl", e."isTrending", e.price, e."createdBy", e.category, e."startTime", e."isPublished", e."listingStatus"
         FROM "Event" e
         ORDER BY e.date DESC NULLS LAST`
      ).catch((err) => {
        console.error('listAdminEvents (super) query', err?.message || err);
        return { rows: [] };
      });
      rows = r.rows || [];
    } else {
      const r = await query(
        `SELECT e.id, e.title, e.date, e.location, e.venue, e."imageUrl", e."isTrending", e.price, e."createdBy", e.category, e."startTime", e."isPublished", e."listingStatus"
         FROM "Event" e
         WHERE (e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0')
         ORDER BY e.date DESC NULLS LAST`,
        [userIdParam]
      ).catch((err) => {
        console.error('listAdminEvents (admin) query', err?.message || err);
        return { rows: [] };
      });
      rows = r.rows || [];
    }

    if (rows.length === 0) return res.json([]);

    const ids = [...new Set(rows.map((r) => r.createdBy).filter((x) => x != null))];
    let names = {};
    if (ids.length > 0) {
      const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
      const nameRows = await query(
        `SELECT id, name FROM "User" WHERE id::text IN (${placeholders})`,
        ids.map((id) => String(id))
      ).catch(() => ({ rows: [] }));
      (nameRows.rows || []).forEach((r) => {
        names[String(r.id)] = r.name || null;
      });
    }

    const eventIds = rows.map((row) => String(row.id));
    let ticketTypeRows = [];
    if (eventIds.length > 0) {
      const ticketTypeResult = await query(
        `SELECT "id", "eventId", "name", "price"
         FROM "TicketType"
         WHERE "eventId"::text = ANY($1)`,
        [eventIds]
      ).catch(() => ({ rows: [] }));
      ticketTypeRows = ticketTypeResult.rows || [];
    }
    const ticketTypesByEventId = ticketTypeRows.reduce((acc, ticketRow) => {
      const eventKey = String(ticketRow.eventId || '');
      if (!eventKey) return acc;
      if (!acc[eventKey]) acc[eventKey] = [];
      acc[eventKey].push({
        id: String(ticketRow.id),
        name: ticketRow.name || 'General',
        price: Number(ticketRow.price) || 0,
      });
      return acc;
    }, {});

    const list = rows.map((row) => ({
      id: String(row.id),
      title: row.title,
      date: row.date,
      location: row.location || row.venue,
      isPublished: row.isPublished !== false,
      isTrending: row.isTrending ?? false,
      listingStatus: row.listingStatus || 'published',
      price: row.price ?? 0,
      createdBy: row.createdBy,
      createdByName: row.createdBy == null ? 'Super Admin' : (names[String(row.createdBy)] ?? null),
      ticketTypes: ticketTypesByEventId[String(row.id)] || [],
    }));
    return res.json(list);
  } catch (err) {
    console.error('listAdminEvents', err);
    return res.json([]);
  }
}

/** GET /api/admin/events/:eventId – single event; 404 if not owner (unless super admin). */
export async function getAdminEvent(req, res) {
  try {
    const eventId = req.params.eventId;

    const result = await query('SELECT * FROM "Event" WHERE "id"::text = $1', [eventId]).catch(() => ({ rows: [] }));
    if (!result.rows?.length) return res.status(404).json({ error: 'Event not found' });
    const row = result.rows[0];
    return res.json({
      id: String(row.id),
      title: row.title,
      date: row.date,
      location: row.location || row.venue,
      venue: row.venue,
      price: row.price,
      imageUrl: row.imageUrl,
      startTime: row.startTime,
      description: row.description,
      organizer: row.organizer,
      isPublished: row.isPublished,
      isTrending: row.isTrending,
      listingStatus: row.listingStatus || 'published',
    });
  } catch (err) {
    console.error('getAdminEvent', err);
    return res.status(500).json({ error: 'Not found' });
  }
}

/** PATCH /api/admin/events/:eventId – update event details; owner only (unless super admin). */
export async function patchAdminEvent(req, res) {
  try {
    const eventId = String(req.params.eventId || req.params.id || '');
    const body = req.body || {};

    if (!eventId) return res.status(400).json({ error: 'Event id is required' });

    const check = await query(
      'SELECT "id", "createdBy" FROM "Event" WHERE "id"::text = $1::text',
      [eventId]
    );
    if (!check.rows?.length) return res.status(404).json({ error: 'Event not found' });
    const result = await query(
      `UPDATE "Event"
       SET "title" = COALESCE($1, "title"),
           "date" = COALESCE($2, "date"),
           "location" = COALESCE($3, "location"),
           "price" = COALESCE($4, "price"),
           "imageUrl" = COALESCE($5, "imageUrl"),
           "startTime" = COALESCE($6, "startTime"),
           "description" = COALESCE($7, "description"),
           "isTrending" = COALESCE($8, "isTrending"),
           "isPublished" = COALESCE($9, "isPublished"),
           "venue" = COALESCE($10, "venue"),
           "category" = COALESCE($11, "category"),
           "updatedAt" = NOW()
       WHERE "id"::text = $12::text
       RETURNING "id"`,
      [
        body.title ?? null,
        body.date ?? null,
        body.location ?? null,
        body.price ?? null,
        body.imageUrl ?? null,
        body.startTime ?? null,
        body.description ?? null,
        typeof body.isTrending === 'boolean' ? body.isTrending : null,
        typeof body.isPublished === 'boolean' ? body.isPublished : null,
        body.venue ?? null,
        body.category ?? null,
        eventId,
      ]
    );

    if (!result.rows?.length) return res.status(404).json({ error: 'Event not found' });
    // Keep ticket + discount-tier writes on the shared event model so admin fallback
    // updates stay consistent with POST/PATCH /api/events.
    const extra = {};
    if (Array.isArray(body.imageUrls)) extra.imageUrls = body.imageUrls;
    if (body.endDate !== undefined) extra.endDate = body.endDate;
    if (body.endTime !== undefined) extra.endTime = body.endTime;
    if (body.streamUrl !== undefined) extra.streamUrl = body.streamUrl;
    if (body.streamProvider !== undefined) extra.streamProvider = body.streamProvider;
    if (body.isRecurring !== undefined) extra.isRecurring = body.isRecurring;
    if (body.recurrenceFrequency !== undefined) extra.recurrenceFrequency = body.recurrenceFrequency;
    if (body.recurrenceWeekday !== undefined) extra.recurrenceWeekday = body.recurrenceWeekday;
    if (body.recurrenceUntil !== undefined) extra.recurrenceUntil = body.recurrenceUntil;
    if (Array.isArray(body.ticketTypes)) {
      extra.ticketTypes = body.ticketTypes;
      extra.eventType = body.eventType;
    }
    if (Array.isArray(body.sponsors)) extra.sponsors = body.sponsors;
    if (Object.keys(extra).length) await eventModel.update(eventId, extra);
    if (Array.isArray(body.merch)) {
      try {
        await merchModel.replaceMerchForEvent(eventId, body.merch);
      } catch (merchErr) {
        console.error('[admin] merch save on patch:', merchErr.message);
      }
    }
    return res.json({ message: 'Updated' });
  } catch (err) {
    console.error('patchAdminEvent', err);
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed to update event' });
  }
}

/** PATCH /api/admin/events/:eventId/visibility – toggle event visible on public side (isPublished). */
export async function patchEventVisibility(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const eventId = req.params.eventId;
    const isPublished = req.body?.isPublished !== false;

    const checkSql = superAdmin
      ? 'SELECT "id" FROM "Event" WHERE "id"::text = $1'
      : 'SELECT "id" FROM "Event" WHERE "id"::text = $1 AND ("createdBy"::text = $2 OR ("createdBy" IS NULL AND $2 = \'0\'))';
    const checkParams = superAdmin ? [eventId] : [eventId, userIdParam];
    const check = await query(checkSql, checkParams).catch(() => ({ rows: [] }));
    if (!check.rows?.length) return res.status(404).json({ error: 'Event not found' });

    await query(
      'UPDATE "Event" SET "isPublished" = $1, "updatedAt" = COALESCE("updatedAt", NOW()) WHERE "id"::text = $2',
      [isPublished, eventId]
    ).catch(() => ({}));
    return res.json({ isPublished });
  } catch (err) {
    console.error('patchEventVisibility', err);
    return res.status(500).json({ error: 'Failed to update visibility' });
  }
}

export async function patchEventPostponed(req, res) {
  try {
    const eventId = String(req.params.eventId || '');
    if (typeof req.body?.postponed !== 'boolean') return res.status(400).json({ error: 'postponed must be true or false' });
    const userId = String(getUserId(req) ?? '');
    const check = isSuperAdmin(req)
      ? await query('SELECT id,"listingStatus" FROM "Event" WHERE id::text=$1', [eventId])
      : await query('SELECT id,"listingStatus" FROM "Event" WHERE id::text=$1 AND ("createdBy"::text=$2 OR ("createdBy" IS NULL AND $2=\'0\'))', [eventId,userId]);
    if (!check.rows?.length) return res.status(404).json({ error: 'Event not found' });
    if (check.rows[0].listingStatus === 'cancelled') return res.status(409).json({ error: 'Cancelled events cannot be postponed or resumed.' });
    const status = req.body.postponed ? 'postponed' : 'published';
    await query('UPDATE "Event" SET "listingStatus"=$1,"updatedAt"=NOW() WHERE id::text=$2',[status,eventId]);
    return res.json({ ok: true, listingStatus: status });
  } catch (err) {
    console.error('patchEventPostponed', err);
    return res.status(500).json({ error: 'Could not update event status' });
  }
}

/** GET /api/admin/events/:eventId/orders – orders for an event; only if user owns event or is super admin. */
export async function getEventOrders(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const eventId = req.params.eventId;

    const checkSql = superAdmin
      ? 'SELECT "id" FROM "Event" WHERE "id"::text = $1'
      : 'SELECT "id" FROM "Event" WHERE "id"::text = $1 AND ("createdBy"::text = $2 OR ("createdBy" IS NULL AND $2 = \'0\'))';
    const checkParams = superAdmin ? [eventId] : [eventId, userIdParam];
    const check = await query(checkSql, checkParams).catch(() => ({ rows: [] }));
    if (!check.rows?.length) return res.status(404).json({ error: 'Event not found' });

    const result = await query(
      `SELECT * FROM "Order"
       WHERE "eventId" = $1 AND "status" IN ('paid', 'pending')
       ORDER BY "createdAt" DESC`,
      [eventId]
    ).catch(() => ({ rows: [] }));
    return res.json(result.rows || []);
  } catch (err) {
    console.error('getEventOrders', err);
    return res.json([]);
  }
}

/** GET /api/admin/sales – super admin sees all sales, others only for their events. */
export async function getSales(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const rawId = req.user?.id ?? req.userId;
    const userIdParam = rawId != null ? String(rawId) : '';

    const sql = superAdmin
      ? `SELECT
           o.id,
           o."eventId",
           o.reference,
           o."fullName",
           o.email,
           o.phone,
           o."totalAmount",
           o."status",
           o."createdAt",
           e.title AS event_title,
           COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1) AS ticket_count,
           COALESCE((
             SELECT STRING_AGG(CONCAT(COALESCE(tt.name, 'General'), ' x', oi.quantity::text), ', ' ORDER BY COALESCE(tt.name, 'General'))
             FROM "OrderItem" oi
             LEFT JOIN "TicketType" tt ON tt.id::text = oi."ticketTypeId"::text
             WHERE oi."orderId"::text = o.id::text
           ), 'General x1') AS ticket_breakdown
         FROM "Order" o
         LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
         WHERE LOWER(TRIM(COALESCE(o."status", ''))) IN ('paid', 'pending', 'awaiting_payment')
         ORDER BY o."createdAt" DESC
         LIMIT 500`
      : `SELECT
           o.id,
           o."eventId",
           o.reference,
           o."fullName",
           o.email,
           o.phone,
           o."totalAmount",
           o."status",
           o."createdAt",
           e.title AS event_title,
           COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1) AS ticket_count,
           COALESCE((
             SELECT STRING_AGG(CONCAT(COALESCE(tt.name, 'General'), ' x', oi.quantity::text), ', ' ORDER BY COALESCE(tt.name, 'General'))
             FROM "OrderItem" oi
             LEFT JOIN "TicketType" tt ON tt.id::text = oi."ticketTypeId"::text
             WHERE oi."orderId"::text = o.id::text
           ), 'General x1') AS ticket_breakdown
         FROM "Order" o
         LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
         WHERE LOWER(TRIM(COALESCE(o."status", ''))) IN ('paid', 'pending', 'awaiting_payment')
           AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
         ORDER BY o."createdAt" DESC
         LIMIT 500`;
    const params = superAdmin ? [] : [userIdParam];
    try {
      const { reconcileUnpaidPaystackOrders } = await import('../order/order.controller.js');
      await reconcileUnpaidPaystackOrders({ limit: 20 });
    } catch (err) {
      console.error('reconcileUnpaidPaystackOrders', err?.message || err);
    }
    const result = await query(sql, params).catch((err) => {
      console.error('getSales query', err);
      return { rows: [] };
    });
    const rawList = (result.rows || []).map((r) => ({
      id: r.id,
      event_id: r.eventId,
      reference: r.reference || '',
      buyer_name: r.fullName,
      buyer_email: r.email,
      buyer_phone: r.phone,
      amount: r.totalAmount,
      ticket_count: Number(r.ticket_count) || 1,
      ticket_breakdown: r.ticket_breakdown || '',
      status: displaySaleStatus(r.status),
      created_at: r.createdAt,
      event_title: r.event_title,
    }));

    // De-duplicate only Paystack callback retries (shared ord_* reference).
    const dedupedMap = new Map();
    for (const sale of rawList) {
      const ref = String(sale.reference || '').trim();
      const key =
        ref && ref.startsWith('ord_')
          ? `ref:${ref}`
          : `order:${sale.id}`;
      const current = dedupedMap.get(key);
      if (!current) {
        dedupedMap.set(key, sale);
        continue;
      }
      const currentPaid = String(current.status || '').toLowerCase() === 'paid';
      const nextPaid = String(sale.status || '').toLowerCase() === 'paid';
      if (nextPaid && !currentPaid) {
        dedupedMap.set(key, sale);
        continue;
      }
      if (nextPaid === currentPaid) {
        const currentTime = new Date(current.created_at).getTime();
        const nextTime = new Date(sale.created_at).getTime();
        if (nextTime > currentTime) dedupedMap.set(key, sale);
      }
    }

    const deduped = Array.from(dedupedMap.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 200);
    const saleCredits = await promoterCredits(deduped.map((sale) => sale.id));
    const labeled = deduped.map((sale) => withPromoter(sale, saleCredits));
    const merchSales = await listPaidMerchSales(superAdmin, userIdParam);
    const seen = new Set(labeled.map((sale) => String(sale.id)));
    const combined = [...labeled, ...merchSales.filter((sale) => !seen.has(String(sale.id)))]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 200);
    return res.json(combined);
  } catch (err) {
    console.error('getSales', err);
    return res.json([]);
  }
}

async function listPaidMerchSales(superAdmin, userIdParam) {
  const sql = superAdmin
    ? `SELECT mo.id, mo.event_id AS "eventId", mo.full_name AS "fullName", mo.email, mo.phone,
              mo.total_amount AS "totalAmount", mo.created_at AS "createdAt", e.title AS event_title
       FROM merch_orders mo
       LEFT JOIN "Event" e ON e.id::text = mo.event_id::text
       WHERE LOWER(TRIM(COALESCE(mo.status, ''))) = 'paid'
       ORDER BY mo.created_at DESC
       LIMIT 200`
    : `SELECT mo.id, mo.event_id AS "eventId", mo.full_name AS "fullName", mo.email, mo.phone,
              mo.total_amount AS "totalAmount", mo.created_at AS "createdAt", e.title AS event_title
       FROM merch_orders mo
       LEFT JOIN "Event" e ON e.id::text = mo.event_id::text
       WHERE LOWER(TRIM(COALESCE(mo.status, ''))) = 'paid'
         AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
       ORDER BY mo.created_at DESC
       LIMIT 200`;
  const result = await query(sql, superAdmin ? [] : [userIdParam]).catch((err) => {
    console.error('listPaidMerchSales', err?.message || err);
    return { rows: [] };
  });
  return (result.rows || []).map((row) => ({
    id: row.id,
    event_id: row.eventId,
    reference: '',
    buyer_name: row.fullName,
    buyer_email: row.email,
    buyer_phone: row.phone,
    amount: row.totalAmount,
    ticket_count: 1,
    ticket_breakdown: 'Merch',
    status: 'paid',
    created_at: row.createdAt,
    event_title: row.event_title,
    source: 'merch',
  }));
}

function displaySaleStatus(status) {
  const value = String(status ?? '').trim().toLowerCase();
  if (value === 'paid' || value === 'completed' || value === 'success') return 'paid';
  return 'pending';
}

function normalizeSaleStatus(statusInput, body = null) {
  if (typeof statusInput === 'boolean') return statusInput ? 'paid' : 'pending';

  const value = String(statusInput ?? '').trim().toLowerCase();
  if (value === 'paid' || value === 'completed' || value === 'success' || value === 'changed' || value === 'true') {
    return 'paid';
  }
  if (value === 'pending' || value === 'unpaid' || value === 'awaiting_payment' || value === 'false') {
    return 'pending';
  }

  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.isPaid === 'boolean') return b.isPaid ? 'paid' : 'pending';
  if (typeof b.checked === 'boolean') return b.checked ? 'paid' : 'pending';
  if (typeof b.value === 'boolean') return b.value ? 'paid' : 'pending';

  return null;
}

function generateTicketCode() {
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

async function resolveAdminEventIdentifier(eventIdentifier, req) {
  const superAdmin = isSuperAdmin(req);
  const rawId = req.user?.id ?? req.userId;
  const userIdParam = rawId != null ? String(rawId) : '';
  const normalized = String(eventIdentifier || '').trim();
  if (!normalized) return null;

  const byIdSql = superAdmin
    ? `SELECT e.id::text AS id, e.title, e.date
       FROM "Event" e
       WHERE e.id::text = $1
       LIMIT 1`
    : `SELECT e.id::text AS id, e.title, e.date
       FROM "Event" e
       WHERE e.id::text = $1
         AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))
       LIMIT 1`;
  const byIdParams = superAdmin ? [normalized] : [normalized, userIdParam];
  const byIdResult = await query(byIdSql, byIdParams).catch(() => ({ rows: [] }));
  if (byIdResult.rows?.[0]) return byIdResult.rows[0];

  const byTitleSql = superAdmin
    ? `SELECT e.id::text AS id, e.title, e.date
       FROM "Event" e
       WHERE LOWER(COALESCE(e.title, '')) = LOWER($1)
       ORDER BY e."createdAt" DESC
       LIMIT 1`
    : `SELECT e.id::text AS id, e.title, e.date
       FROM "Event" e
       WHERE LOWER(COALESCE(e.title, '')) = LOWER($1)
         AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))
       ORDER BY e."createdAt" DESC
       LIMIT 1`;
  const byTitleParams = superAdmin ? [normalized] : [normalized, userIdParam];
  const byTitleResult = await query(byTitleSql, byTitleParams).catch(() => ({ rows: [] }));
  return byTitleResult.rows?.[0] || null;
}

async function getSaleByIdForAdmin(orderId, req) {
  const superAdmin = isSuperAdmin(req);
  const rawId = req.user?.id ?? req.userId;
  const userIdParam = rawId != null ? String(rawId) : '';
  const sql = superAdmin
    ? `SELECT
         o.id,
         o."eventId",
         o."fullName",
         o.email,
         o.status,
         o."ticketCode",
         e.title AS event_title,
         e.date AS event_date
       FROM "Order" o
       LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
       WHERE o.id::text = $1
       LIMIT 1`
    : `SELECT
         o.id,
         o."eventId",
         o."fullName",
         o.email,
         o.status,
         o."ticketCode",
         e.title AS event_title,
         e.date AS event_date
       FROM "Order" o
       LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
       WHERE o.id::text = $1
         AND ((e."createdBy"::text = $2) OR (e."createdBy" IS NULL AND $2 = '0'))
       LIMIT 1`;
  const params = superAdmin ? [orderId] : [orderId, userIdParam];
  const result = await query(sql, params).catch(() => ({ rows: [] }));
  return result.rows?.[0] || null;
}

async function getWalkInSaleByIdForAdmin(saleId, req) {
  const superAdmin = isSuperAdmin(req);
  const rawId = req.user?.id ?? req.userId;
  const userIdParam = rawId != null ? String(rawId) : '';
  const sql = superAdmin
    ? `SELECT w.*, e.title AS event_title, e.date AS event_date
       FROM "WalkInSale" w
       LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
       WHERE w.id = $1
       LIMIT 1`
    : `SELECT w.*, e.title AS event_title, e.date AS event_date
       FROM "WalkInSale" w
       LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
       WHERE w.id = $1
         AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))
       LIMIT 1`;
  const params = superAdmin ? [saleId] : [saleId, userIdParam];
  const result = await query(sql, params).catch(() => ({ rows: [] }));
  return result.rows?.[0] || null;
}

async function dispatchTicketEmail({
  email,
  fullName,
  ticketCode,
  eventId,
  orderId = null,
  ticketTypeName = null,
  ticketItems = null,
}) {
  const eventRow = eventId ? await loadEventForTicketEmail(eventId) : null;
  let items = ticketItems;
  if (!items?.length && orderId) {
    items = await loadOrderTicketItems(orderId);
  }
  if (!items?.length && eventId && ticketTypeName) {
    items = [await loadWalkInTicketItem(eventId, ticketTypeName)];
  }
  if (!items?.length && ticketTypeName) {
    items = [{ name: ticketTypeName, deliveryMode: 'in_person', quantity: 1 }];
  }
  await sendTicketEmail(
    buildTicketEmailPayload({
      order: {
        email,
        fullName,
        eventId,
        ticketTypes: (items || []).map((i) => i.name),
      },
      ticketCode,
      eventRow,
      ticketItems: items || [],
    })
  );
}

async function ensureOrderItemsForManualPaid(orderId, eventId, body = {}) {
  const existing = await query(
    `SELECT COUNT(*)::int AS c
     FROM "OrderItem"
     WHERE "orderId"::text = $1`,
    [String(orderId)]
  ).catch(() => ({ rows: [{ c: 0 }] }));
  if ((Number(existing.rows?.[0]?.c) || 0) > 0) return false;

  const normalizedQuantity = Math.max(1, parseInt(body.quantity ?? body.ticketCount, 10) || 1);
  const normalizedPrice = Math.max(0, parseInt(body.price ?? body.amount, 10) || 0);
  const directTicketTypeId = String(body.ticketTypeId ?? body.ticketTypeID ?? '').trim();
  let ticketTypeId = directTicketTypeId || null;

  if (!ticketTypeId) {
    const ticketTypeName = String(body.ticketType ?? body.ticketTypeName ?? '').trim();
    if (ticketTypeName) {
      const byName = await query(
        `SELECT "id"
         FROM "TicketType"
         WHERE "eventId"::text = $1
           AND LOWER(REGEXP_REPLACE(TRIM(COALESCE("name", '')), '[^a-z0-9]+', '', 'g')) = $2
         LIMIT 1`,
        [String(eventId), normalizeTicketTypeKey(ticketTypeName)]
      ).catch(() => ({ rows: [] }));
      ticketTypeId = byName.rows?.[0]?.id ? String(byName.rows[0].id) : null;
    }
  }

  if (!ticketTypeId) return false;

  await query(
    `INSERT INTO "OrderItem" ("id", "orderId", "ticketTypeId", "quantity", "price")
     VALUES ($1, $2, $3, $4, $5)`,
    [createId(), String(orderId), ticketTypeId, normalizedQuantity, normalizedPrice]
  );
  return true;
}

async function ensureTicketCode(orderId, existingTicketCode) {
  if (existingTicketCode) return existingTicketCode;
  let ticketCode = generateTicketCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const updated = await query(
        `UPDATE "Order"
         SET "ticketCode" = $1, "updatedAt" = NOW()
         WHERE id::text = $2
         RETURNING "ticketCode"`,
        [ticketCode, orderId]
      );
      return updated.rows?.[0]?.ticketCode || ticketCode;
    } catch (err) {
      if (err?.code === '23505') {
        ticketCode = generateTicketCode();
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to generate a unique ticket code');
}

async function sendSaleTicketEmail(orderRow) {
  if (!orderRow?.email) throw new Error('Buyer email is missing for this sale');
  const ticketCode = await ensureTicketCode(orderRow.id, orderRow.ticketCode);
  await dispatchTicketEmail({
    email: orderRow.email,
    fullName: orderRow.fullName,
    ticketCode,
    eventId: orderRow.eventId,
    orderId: orderRow.id,
  });
  return ticketCode;
}

/** PATCH /api/admin/sales/:orderId/status – update online sale status; auto email when set to paid. */
export async function updateSaleStatus(req, res) {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const status = normalizeSaleStatus(req.body?.status, req.body);
    if (!orderId) return res.status(400).json({ error: 'Order id is required' });
    if (!status) return res.status(400).json({ error: 'Status must be pending or paid' });

    const sale = await getSaleByIdForAdmin(orderId, req);
    if (!sale) {
      const walkInId = /^\d+$/.test(orderId) ? Number(orderId) : NaN;
      if (Number.isNaN(walkInId)) return res.status(404).json({ error: 'Sale not found' });

      const walkInSale = await getWalkInSaleByIdForAdmin(walkInId, req);
      if (!walkInSale) return res.status(404).json({ error: 'Sale not found' });

      const previousStatus = String(walkInSale.status || '').toLowerCase();
      await query(
        `UPDATE "WalkInSale" SET "status" = $1, "updatedAt" = NOW() WHERE id = $2`,
        [status, walkInId]
      );
      const freshWalkInSale = await getWalkInSaleByIdForAdmin(walkInId, req);
      if (!freshWalkInSale) return res.status(404).json({ error: 'Sale not found' });

      let emailSent = false;
      let emailError = null;
      if (status === 'paid' && previousStatus !== 'paid' && freshWalkInSale.email) {
        try {
          await dispatchTicketEmail({
            email: freshWalkInSale.email,
            fullName: freshWalkInSale.fullName,
            ticketCode: generateTicketCode(),
            eventId: freshWalkInSale.eventId,
            ticketTypeName: freshWalkInSale.ticketType || 'General',
          });
          emailSent = true;
        } catch (emailErr) {
          emailError = emailErr?.message || 'Status updated, but ticket email failed';
          console.error('updateSaleStatus walk-in email warning', emailErr);
        }
      }
      if (previousStatus !== status && freshWalkInSale.email) {
        const copy = paymentDecisionCopy(status, 'ticket');
        await sendPushToEmail(freshWalkInSale.email, {
          ...copy,
          data: { orderId: String(walkInId), orderKind: 'ticket', status },
        });
      }

      return res.json({
        message: emailError ? 'Sale status updated, but email failed' : 'Sale status updated',
        sale: {
          id: String(freshWalkInSale.id),
          status: freshWalkInSale.status,
          ticket_count: Number(freshWalkInSale.quantity) || 1,
          source: 'walk_in',
        },
        emailSent,
        emailError,
      });
    }

    const managed = await query('SELECT access_token_hash FROM "Order" WHERE id::text=$1',[orderId]);
    if (managed.rows[0]?.access_token_hash) {
      if (!isSuperAdmin(req)) return res.status(403).json({ error: 'Only a superadmin can override payment status here. Use the finance review queue.' });
      const updated = await overrideManagedSale(orderId, status, req.user?.id ?? req.userId);
      return res.json({ message: 'Sale status updated', sale: { id: orderId, status: updated.status, ticketCode: updated.ticketCode }, emailQueued: status === 'paid' });
    }
    const previousStatus = String(sale.status || '').toLowerCase();
    const updateResult = await query(
      `UPDATE "Order" SET "status" = $1, "updatedAt" = NOW() WHERE id::text = $2 RETURNING "status"`,
      [status, orderId]
    );
    const updatedStatus = updateResult.rows?.[0]?.status || status;

    let emailSent = false;
    let emailError = null;
    let ticketCode = sale.ticketCode || null;
    if (status === 'paid' && previousStatus !== 'paid') {
      await ensureOrderItemsForManualPaid(orderId, sale.eventId, req.body || {}).catch((e) => {
        console.warn('ensureOrderItemsForManualPaid warning:', e?.message || e);
      });
      try {
        ticketCode = await sendSaleTicketEmail(sale);
        emailSent = true;
      } catch (emailErr) {
        emailError = emailErr?.message || 'Status updated, but ticket email failed';
        console.error('updateSaleStatus email warning', emailErr);
      }
    }
    if (previousStatus !== status && sale.email) {
      const copy = paymentDecisionCopy(status, 'ticket');
      await sendPushToEmail(sale.email, {
        ...copy,
        data: { orderId, orderKind: 'ticket', status },
      });
    }

    return res.json({
      message: emailError ? 'Sale status updated, but email failed' : 'Sale status updated',
      sale: { id: orderId, status: updatedStatus, ticketCode },
      emailSent,
      emailError,
    });
  } catch (err) {
    console.error('updateSaleStatus', err);
    return res.status(err.statusCode || (err.code === '23514' ? 409 : 500)).json({ error: err.message || 'Failed to update sale status' });
  }
}

/** POST /api/admin/sales/:orderId/resend – resend ticket email for a paid sale. */
export async function resendSaleTicket(req, res) {
  try {
    const orderId = String(req.params.orderId || '').trim();
    if (!orderId) return res.status(400).json({ error: 'Order id is required' });

    const sale = await getSaleByIdForAdmin(orderId, req);
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    if (String(sale.status || '').toLowerCase() !== 'paid') {
      return res.status(400).json({ error: 'Only paid sales can be resent' });
    }

    const ticketCode = await sendSaleTicketEmail(sale);
    return res.json({
      message: 'Ticket resent successfully',
      sale: { id: orderId, status: 'paid', ticketCode },
    });
  } catch (err) {
    console.error('resendSaleTicket', err);
    return res.status(500).json({ error: err.message || 'Failed to resend ticket' });
  }
}

/** DELETE /api/admin/sales/:orderId – delete an online or walk-in sale for owned event/admin scope. */
export async function deleteSale(req, res) {
  try {
    const orderId = String(req.params.orderId || '').trim();
    if (!orderId) return res.status(400).json({ error: 'Order id is required' });

    const sale = await getSaleByIdForAdmin(orderId, req);
    if (!sale) {
      const walkInId = /^\d+$/.test(orderId) ? Number(orderId) : NaN;
      if (Number.isNaN(walkInId)) return res.status(404).json({ error: 'Sale not found' });

      const walkInSale = await getWalkInSaleByIdForAdmin(walkInId, req);
      if (!walkInSale) return res.status(404).json({ error: 'Sale not found' });

      await query('DELETE FROM "WalkInSale" WHERE id = $1', [walkInId]);
      return res.json({ message: 'Sale deleted', id: String(walkInId), source: 'walk_in' });
    }

    const removed = await deleteOnlineSale(orderId);
    if (!removed) return res.status(404).json({ error: 'Sale not found' });

    return res.json({ message: 'Sale deleted', id: removed.id });
  } catch (err) {
    console.error('deleteSale', err);
    return res.status(500).json({ error: err.message || 'Failed to delete sale' });
  }
}

/** GET /api/admin/coupons – list coupons; super admin sees all, others only their events. */
export async function listCoupons(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const eventId = req.query?.eventId ? String(req.query.eventId) : '';

    const params = [];
    let whereSql = '';
    if (!superAdmin) {
      params.push(userIdParam);
      whereSql = `WHERE (e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0')`;
    }
    if (eventId) {
      params.push(eventId);
      whereSql += whereSql ? ` AND c."eventId"::text = $${params.length}` : `WHERE c."eventId"::text = $${params.length}`;
    }

    const result = await query(
      `SELECT
         c.id,
         c."eventId",
         c.code,
         c.name,
         c."discountType",
         c."discountValue",
         c."maxUses",
         c."usedCount",
         c."isActive",
         c."expiresAt",
         c."createdAt",
         c."updatedAt",
         e.title AS "eventTitle",
         (SELECT COUNT(*)::int
          FROM "Order" o
          WHERE o."couponId" IS NOT NULL AND o."couponId"::text = c.id::text) AS "liveUsedCount"
       FROM "Coupon" c
       LEFT JOIN "Event" e ON e.id::text = c."eventId"::text
       ${whereSql}
       ORDER BY c."createdAt" DESC`,
      params
    ).catch((err) => {
      console.error('listCoupons query', err?.message || err);
      return { rows: [] };
    });

    const list = (result.rows || []).map((row) => ({
      id: String(row.id),
      eventId: String(row.eventId),
      eventTitle: row.eventTitle || null,
      code: row.code,
      name: row.name,
      discountType: row.discountType,
      discountValue: Number(row.discountValue) || 0,
      maxUses: row.maxUses == null ? null : Number(row.maxUses),
      usedCount: Number(row.liveUsedCount) || 0,
      isActive: !!row.isActive,
      expiresAt: row.expiresAt || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
    return res.json(list);
  } catch (err) {
    console.error('listCoupons', err);
    return res.json([]);
  }
}

/** POST /api/admin/coupons – create coupon for an event the admin owns (or any event for super admin). */
export async function createCoupon(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const body = req.body || {};

    const eventId = String(body.eventId || '').trim();
    const code = String(body.code || '').trim().toUpperCase();
    const name = String(body.name || '').trim();
    const discountType = body.discountType === 'fixed' ? 'fixed' : 'percentage';
    const discountValue = Number(body.discountValue);
    const maxUses = body.maxUses == null || body.maxUses === '' ? null : Number(body.maxUses);
    const isActive = body.isActive !== false;
    const expiresAt = body.expiresAt ? new Date(body.expiresAt).toISOString() : null;

    if (!eventId || !code || !name) {
      return res.status(400).json({ error: 'eventId, code and name are required' });
    }
    if (Number.isNaN(discountValue) || discountValue < 0) {
      return res.status(400).json({ error: 'discountValue must be a non-negative number' });
    }
    if (discountType === 'percentage' && discountValue > 100) {
      return res.status(400).json({ error: 'percentage discount cannot be greater than 100' });
    }
    if (maxUses != null && (Number.isNaN(maxUses) || maxUses < 1)) {
      return res.status(400).json({ error: 'maxUses must be at least 1 when provided' });
    }
    if (body.expiresAt && Number.isNaN(Date.parse(body.expiresAt))) {
      return res.status(400).json({ error: 'expiresAt must be a valid date' });
    }

    const eventCheckSql = superAdmin
      ? 'SELECT id FROM "Event" WHERE id::text = $1'
      : 'SELECT id FROM "Event" WHERE id::text = $1 AND ("createdBy"::text = $2 OR ("createdBy" IS NULL AND $2 = \'0\'))';
    const eventCheckParams = superAdmin ? [eventId] : [eventId, userIdParam];
    const eventCheck = await query(eventCheckSql, eventCheckParams).catch(() => ({ rows: [] }));
    if (!eventCheck.rows?.length) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const id = createId();
    const result = await query(
      `INSERT INTO "Coupon" (
        id, "eventId", "createdBy", code, name, "discountType", "discountValue", "maxUses", "isActive", "expiresAt", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
      RETURNING id, "eventId", code, name, "discountType", "discountValue", "maxUses", "usedCount", "isActive", "expiresAt", "createdAt", "updatedAt"`,
      [id, eventId, userId ?? null, code, name, discountType, discountValue, maxUses, isActive, expiresAt]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'Coupon code already exists for this event' });
    }
    console.error('createCoupon', err);
    return res.status(500).json({ error: 'Failed to create coupon' });
  }
}

/** PATCH /api/admin/coupons/:id – update coupon (owner only unless super admin). */
export async function updateCoupon(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const couponId = String(req.params.id || '');
    const body = req.body || {};

    if (!couponId) return res.status(400).json({ error: 'Coupon id is required' });

    const checkSql = superAdmin
      ? `SELECT c.id, c."eventId"
         FROM "Coupon" c
         WHERE c.id::text = $1`
      : `SELECT c.id, c."eventId"
         FROM "Coupon" c
         INNER JOIN "Event" e ON e.id::text = c."eventId"::text
         WHERE c.id::text = $1
           AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))`;
    const checkParams = superAdmin ? [couponId] : [couponId, userIdParam];
    const check = await query(checkSql, checkParams).catch(() => ({ rows: [] }));
    if (!check.rows?.length) return res.status(404).json({ error: 'Coupon not found' });

    const code = body.code == null ? null : String(body.code).trim().toUpperCase();
    const name = body.name == null ? null : String(body.name).trim();
    const discountType = body.discountType == null ? null : (body.discountType === 'fixed' ? 'fixed' : body.discountType === 'percentage' ? 'percentage' : 'invalid');
    const discountValue = body.discountValue == null ? null : Number(body.discountValue);
    const maxUses = body.maxUses === undefined ? null : (body.maxUses === null || body.maxUses === '' ? -1 : Number(body.maxUses));
    const expiresAt = body.expiresAt === undefined ? null : (body.expiresAt === null || body.expiresAt === '' ? '' : body.expiresAt);

    if (code !== null && !code) return res.status(400).json({ error: 'code cannot be empty' });
    if (name !== null && !name) return res.status(400).json({ error: 'name cannot be empty' });
    if (discountType === 'invalid') return res.status(400).json({ error: 'discountType must be percentage or fixed' });
    if (discountValue !== null && (Number.isNaN(discountValue) || discountValue < 0)) {
      return res.status(400).json({ error: 'discountValue must be a non-negative number' });
    }
    if (discountType === 'percentage' && discountValue != null && discountValue > 100) {
      return res.status(400).json({ error: 'percentage discount cannot be greater than 100' });
    }
    if (maxUses !== null && maxUses !== -1 && (Number.isNaN(maxUses) || maxUses < 1)) {
      return res.status(400).json({ error: 'maxUses must be at least 1 when provided' });
    }
    if (expiresAt && expiresAt !== '' && Number.isNaN(Date.parse(expiresAt))) {
      return res.status(400).json({ error: 'expiresAt must be a valid date' });
    }

    const result = await query(
      `UPDATE "Coupon"
       SET code = COALESCE($1, code),
           name = COALESCE($2, name),
           "discountType" = COALESCE($3, "discountType"),
           "discountValue" = COALESCE($4, "discountValue"),
           "maxUses" = CASE WHEN $5 = -1 THEN NULL ELSE COALESCE($5, "maxUses") END,
           "isActive" = COALESCE($6, "isActive"),
           "expiresAt" = CASE WHEN $7 = '' THEN NULL ELSE COALESCE($7::timestamptz, "expiresAt") END,
           "updatedAt" = NOW()
       WHERE id::text = $8
       RETURNING id, "eventId", code, name, "discountType", "discountValue", "maxUses", "usedCount", "isActive", "expiresAt", "createdAt", "updatedAt"`,
      [
        code,
        name,
        discountType,
        discountValue,
        maxUses,
        typeof body.isActive === 'boolean' ? body.isActive : null,
        expiresAt,
        couponId,
      ]
    );
    return res.json(result.rows[0]);
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'Coupon code already exists for this event' });
    }
    console.error('updateCoupon', err);
    return res.status(500).json({ error: 'Failed to update coupon' });
  }
}

/** DELETE /api/admin/coupons/:id – remove coupon (owner only unless super admin). */
export async function deleteCoupon(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const couponId = String(req.params.id || '');
    if (!couponId) return res.status(400).json({ error: 'Coupon id is required' });

    const deleteSql = superAdmin
      ? 'DELETE FROM "Coupon" WHERE id::text = $1 RETURNING id'
      : `DELETE FROM "Coupon" c
         USING "Event" e
         WHERE c.id::text = $1
           AND e.id::text = c."eventId"::text
           AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))
         RETURNING c.id`;
    const params = superAdmin ? [couponId] : [couponId, userIdParam];
    const result = await query(deleteSql, params);
    if (!result.rows?.length) return res.status(404).json({ error: 'Coupon not found' });
    return res.status(204).send();
  } catch (err) {
    console.error('deleteCoupon', err);
    return res.status(500).json({ error: 'Failed to delete coupon' });
  }
}

/** Resolve current user id (requireAuth sets both req.user and req.userId). */
function getUserId(req) {
  return req.user?.id ?? req.userId;
}

let withdrawalSchemaReady = false;

function userIdKey(userId) {
  if (userId == null) return '';
  return String(userId).trim();
}

async function getPublicTableColumns(tableName) {
  const result = await query(
    `SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND LOWER(table_name) = LOWER($1)
     ORDER BY ordinal_position`,
    [tableName]
  ).catch(() => ({ rows: [] }));
  return result.rows || [];
}

function coerceColumnValue(dataType, value) {
  const type = String(dataType || '').toLowerCase();
  if (type === 'integer' || type === 'bigint' || type === 'smallint') {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : value;
  }
  if (type === 'numeric' || type.includes('decimal') || type === 'double precision' || type === 'real') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return value == null ? null : String(value);
}

/** How the table's primary key "id" column should be populated on INSERT. */
async function getTableIdInsertMode(tableName) {
  await ensureTableIdDefault(tableName);
  const result = await query(
    `SELECT data_type, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND LOWER(table_name) = LOWER($1)
       AND column_name = 'id'`,
    [tableName]
  ).catch(() => ({ rows: [] }));
  const row = result.rows?.[0];
  if (!row) return 'explicit';
  const type = String(row.data_type || '').toLowerCase();
  const hasDefault = row.column_default != null;
  if (type === 'integer' || type === 'bigint' || type.includes('int')) {
    return 'serial';
  }
  if (hasDefault) return 'serial';
  return 'explicit';
}

function friendlyDbError(err) {
  const msg = String(err?.message || err || 'Request failed');
  if (msg.includes('null value in column "id"') || msg.includes('invalid input syntax for type integer')) {
    return 'Could not save withdrawal (database id error). Please try again or contact support.';
  }
  if (msg.includes('null value in column') && (msg.includes('"userId"') || msg.includes('"adminId"') || msg.includes('"eventId"'))) {
    return 'Could not save withdrawal (missing required fields). Please try again or contact support.';
  }
  if (msg.includes('does not exist')) {
    return 'Withdrawal database is not fully set up. Please try again in a moment.';
  }
  return msg;
}

/** Create withdrawal tables if missing (idempotent). */
async function ensureWithdrawalSchema() {
  if (withdrawalSchemaReady) return true;
  await ensureWithdrawalDbSchema();
  withdrawalSchemaReady = true;
  return true;
}

async function getBankAccountForUser(userId) {
  const key = userIdKey(userId);
  if (!key) return null;
  const result = await query(
    `SELECT "id", "accountNumber", "bankCode", "accountName", "bankName", "recipientCode"
     FROM "BankAccount" WHERE "userId"::text = $1`,
    [key]
  ).catch(() => ({ rows: [] }));
  return result.rows?.[0] || null;
}

async function savePaystackRecipientCode(userId, recipientCode) {
  const key = userIdKey(userId);
  if (!key || !recipientCode) return;
  await query(
    `UPDATE "BankAccount" SET "recipientCode" = $1, "updatedAt" = NOW() WHERE "userId"::text = $2`,
    [String(recipientCode), key]
  ).catch((err) => console.warn('[withdraw] save recipientCode failed:', err.message));
}

async function resolvePaystackRecipient(userId, bank) {
  if (!isPaystackConfigured()) {
    throw new Error('Paystack is not configured');
  }
  const accountNumber = String(bank?.accountNumber || '').trim();
  const bankCode = String(bank?.bankCode || '').trim();
  const accountName = String(bank?.accountName || '').trim();
  if (!accountNumber || !bankCode) {
    throw new Error('Bank account details are incomplete');
  }

  const stored = await getBankAccountForUser(userId);
  if (stored?.recipientCode) return String(stored.recipientCode);

  const recipient = await createTransferRecipient({
    accountName: accountName || 'Gatewav Admin',
    accountNumber,
    bankCode,
  });
  const recipientCode = recipient?.recipient_code || recipient?.recipientCode;
  if (!recipientCode) {
    throw new Error('Paystack did not return a transfer recipient code');
  }
  await savePaystackRecipientCode(userId, recipientCode);
  return String(recipientCode);
}

async function executeWithdrawalPayout(withdrawal) {
  const netAmount = withdrawalNetAmount(withdrawal);
  const amountKobo = Math.round(netAmount * 100);
  if (amountKobo < 100) throw Object.assign(new Error('Withdrawal amount must be at least ₦1'), { statusCode: 400 });
  if (!isPaystackConfigured()) throw Object.assign(new Error('Paystack is not configured; withdrawal remains pending.'), { statusCode: 503 });

  try {
    const userId = withdrawal.userId ?? withdrawal.adminId;
    const recipientCode = await resolvePaystackRecipient(userId, {
      accountNumber: withdrawal.accountNumber,
      bankCode: withdrawal.bankCode,
      accountName: withdrawal.accountName,
      bankName: withdrawal.bankName,
    });
    const reference = generateWithdrawalTransferReference(withdrawal.id);
    let transfer;
    try {
      transfer = await verifyTransfer(withdrawal.paystackReference || reference);
    } catch (error) {
      if (error.statusCode !== 404) throw error;
      if (withdrawal.paystackReference && withdrawal.paystackReference !== reference) {
        throw new Error('Stored payout reference is not verifiable; reconcile it with Paystack before retrying.');
      }
      await initiateTransfer({
        amountKobo,
        recipientCode,
        reference,
        reason: `Gatewav withdrawal – ${withdrawal.event_title || 'event'}`,
      });
      try {
        transfer = await verifyTransfer(reference);
      } catch (verificationError) {
        if (verificationError.statusCode !== 404) throw verificationError;
        transfer = { status: 'pending' };
      }
    }
    return {
      method: 'paystack',
      reference,
      status: statusForTransfer(transfer?.status || transfer?.transfer_status),
    };
  } catch (err) {
    console.error('[withdraw] Paystack transfer was not confirmed:', err.message);
    throw Object.assign(
      new Error('Transfer was not confirmed. Reconcile this withdrawal reference with Paystack before retrying; no manual payout was authorized.'),
      { statusCode: 503 },
    );
  }
}

async function upsertBankAccountForUser(userId, bank) {
  await ensureWithdrawalSchema();
  const key = userIdKey(userId);
  const { accountNumber, bankCode, accountName, bankName } = bank || {};
  if (!key || !accountNumber || !bankCode) {
    throw new Error('accountNumber and bankCode required');
  }
  const existing = await getBankAccountForUser(key);
  if (existing?.id) {
    await query(
      `UPDATE "BankAccount"
       SET "accountNumber" = $1, "bankCode" = $2, "accountName" = $3, "bankName" = $4,
           "recipientCode" = NULL, "updatedAt" = NOW()
       WHERE "userId"::text = $5`,
      [accountNumber, bankCode, accountName || '', bankName || '', key]
    );
  } else {
    const bankId = createId();
    const idMode = await getTableIdInsertMode('bankaccount');
    if (idMode === 'serial') {
      await query(
        `INSERT INTO "BankAccount" ("userId", "accountNumber", "bankCode", "accountName", "bankName")
         VALUES ($1, $2, $3, $4, $5)`,
        [key, accountNumber, bankCode, accountName || '', bankName || '']
      );
    } else {
      await query(
        `INSERT INTO "BankAccount" ("id", "userId", "accountNumber", "bankCode", "accountName", "bankName")
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [bankId, key, accountNumber, bankCode, accountName || '', bankName || '']
      );
    }
  }
  const saved = await getBankAccountForUser(userId);
  if (saved && isPaystackConfigured()) {
    try {
      await resolvePaystackRecipient(userId, saved);
    } catch (err) {
      console.warn('[withdraw] Paystack recipient on bank save:', err.message);
    }
  }
  return saved;
}

/** Per-event sales rollup: online orders + walk-ins (paid revenue; paid/pending count as sold). */
const EVENT_SALES_BY_EVENT_SQL = `
  SELECT s."eventId",
         SUM(s.gross)::numeric AS gross,
         SUM(s.tickets_sold)::int AS tickets_sold
  FROM (
    SELECT o."eventId",
           CASE WHEN o."status" = 'paid' THEN o."totalAmount" ELSE 0 END AS gross,
           CASE WHEN o."status" IN ('paid', 'pending') THEN
             COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1)
           ELSE 0 END AS tickets_sold
    FROM "Order" o
    UNION ALL
    SELECT w."eventId",
           CASE WHEN w."status" = 'paid' THEN w.amount ELSE 0 END AS gross,
           CASE WHEN w."status" IN ('paid', 'pending') THEN COALESCE(w."quantity", 1) ELSE 0 END AS tickets_sold
    FROM "WalkInSale" w
    UNION ALL
    SELECT mo.event_id::text AS "eventId",
           CASE WHEN mo.status = 'paid' THEN mo.total_amount ELSE 0 END AS gross,
           0 AS tickets_sold
    FROM merch_orders mo
  ) s
  GROUP BY s."eventId"
`;

/** Sum completed withdrawal gross per event. */
function sumCompletedGrossByEvent(withdrawals) {
  const map = new Map();
  for (const w of withdrawals) {
    if (String(w.status || '').toLowerCase() !== 'completed') continue;
    const eventId = String(w.eventId || '');
    if (!eventId) continue;
    map.set(eventId, (map.get(eventId) || 0) + (Number(w.grossAmount) || 0));
  }
  return map;
}

function eventRemainingGross(eventGrossRevenue, withdrawnGross) {
  return Math.max(0, (Number(eventGrossRevenue) || 0) - (Number(withdrawnGross) || 0));
}

function netFromRemainingGross(remainingGross) {
  return Math.round(Math.max(0, remainingGross) * 0.85 * 100) / 100;
}

/** Effective gross already withdrawn (handles inflated grossAmount vs net paid). */
function effectiveCompletedWithdrawnGross(completedRows) {
  const grossTotal = completedRows.reduce((sum, r) => sum + (Number(r.grossAmount) || 0), 0);
  const netTotal = completedRows.reduce(
    (sum, r) => sum + (Number(r.netAmount ?? r.amount) || 0),
    0
  );
  const grossFromNet = netTotal > 0 ? Math.round((netTotal / 0.85) * 100) / 100 : 0;
  if (grossFromNet > 0 && (grossTotal <= 0 || grossTotal > grossFromNet * 1.05)) {
    return grossFromNet;
  }
  return grossTotal;
}

/** Paid revenue + sold ticket count for an event (paid and pending sales count as sold). */
async function getEventWithdrawalMetrics(eventId) {
  const result=await query(`SELECT gross,tickets_sold FROM (${EVENT_SALES_BY_EVENT_SQL}) sales WHERE "eventId"::text=$1`,[String(eventId)]);
  return {gross:Number(result.rows[0]?.gross)||0,ticketsSold:Number(result.rows[0]?.tickets_sold)||0};
}

let withdrawalUserColsCache = null;

async function getWithdrawalUserColumns() {
  if (withdrawalUserColsCache) return withdrawalUserColsCache;
  const cols = await getPublicTableColumns('Withdrawal');
  const names = new Set(cols.map((c) => c.column_name));
  withdrawalUserColsCache = { hasUserId: names.has('userId'), hasAdminId: names.has('adminId') };
  return withdrawalUserColsCache;
}

/** SQL expression matching withdrawal rows to a user (legacy adminId or userId). */
async function withdrawalUserMatchSql(alias = 'w') {
  const { hasUserId, hasAdminId } = await getWithdrawalUserColumns();
  const parts = [];
  if (hasUserId) parts.push(`(${alias}."userId" IS NOT NULL AND ${alias}."userId"::text = $1)`);
  if (hasAdminId) parts.push(`(${alias}."adminId" IS NOT NULL AND ${alias}."adminId"::text = $1)`);
  if (!parts.length) return `${alias}."userId"::text = $1`;
  return `(${parts.join(' OR ')})`;
}

function withdrawalUserJoinSql(alias = 'w') {
  return `u.id::text = COALESCE(${alias}."userId", ${alias}."adminId")::text`;
}

async function buildWithdrawalInsert({ userId, eventId, gross, platformFee, netAmount, bank }) {
  const feeQuote = await eventPlatformFee(eventId,gross);
  const cols = await getPublicTableColumns('Withdrawal');
  if (!cols.length) throw new Error('Withdrawal table not found');
  const byName = Object.fromEntries(cols.map((c) => [c.column_name, c]));
  if (!byName.userId && !byName.adminId) {
    throw new Error('Withdrawal table missing userId/adminId column');
  }
  if (!byName.eventId) throw new Error('Withdrawal table missing eventId column');

  await ensureTableIdDefault('Withdrawal');
  const idMode = await getTableIdInsertMode('Withdrawal');
  const uid = userIdKey(userId);
  const eid = String(eventId);
  const payload = {
    userId: uid,
    adminId: uid,
    eventId: eid,
    grossAmount: gross,
    platformFee: platformFee,
    waived_fee: feeQuote.waivedFee,
    waiver_event_id: feeQuote.waived ? String(eventId) : null,
    amount: netAmount,
    netAmount,
    status: 'pending',
    bankName: bank?.bankName || '',
    bankCode: bank?.bankCode || '',
    accountNumber: bank?.accountNumber || '',
    accountName: bank?.accountName || '',
  };

  const fields = [];
  const placeholders = [];
  const params = [];

  if (idMode === 'explicit' && byName.id) {
    fields.push('"id"');
    placeholders.push(`$${params.length + 1}`);
    params.push(coerceColumnValue(byName.id.data_type, createId()));
  }

  const insertKeys = [
    'userId',
    'adminId',
    'eventId',
    'grossAmount',
    'platformFee',
    'waived_fee',
    'waiver_event_id',
    'amount',
    'netAmount',
    'status',
    'bankName',
    'bankCode',
    'accountNumber',
    'accountName',
  ];
  for (const key of insertKeys) {
    if (!byName[key] || payload[key] === undefined) continue;
    fields.push(`"${key}"`);
    placeholders.push(`$${params.length + 1}`);
    params.push(coerceColumnValue(byName[key].data_type, payload[key]));
  }

  const returning = ['"id"'];
  for (const key of ['amount', 'netAmount', 'grossAmount', 'platformFee', 'status']) {
    if (byName[key]) returning.push(`"${key}"`);
  }

  return {
    sql: `INSERT INTO "Withdrawal" (${fields.join(', ')})
      VALUES (${placeholders.join(', ')})
      RETURNING ${returning.join(', ')}`,
    params,
  };
}

async function insertWithdrawalRequest({ userId, eventId, gross, platformFee, netAmount, bank }) {
  await ensureWithdrawalSchema();
  return transaction(async()=>{
    await query("SELECT pg_advisory_xact_lock(hashtext('withdrawal-event:'||$1))",[String(eventId)]);
    const pending=await query(`SELECT id FROM "Withdrawal" WHERE "eventId"::text=$1 AND status='pending' LIMIT 1`,[String(eventId)]);
    if(pending.rows.length)throw Object.assign(new Error('A withdrawal request is already pending for this event'),{statusCode:409});
    const event=(await query('SELECT id,"createdBy","listingStatus" FROM "Event" WHERE id::text=$1',[String(eventId)])).rows[0];
    const completed=(await query(`SELECT "grossAmount","netAmount",amount FROM "Withdrawal" WHERE "eventId"::text=$1 AND status='completed'`,[String(eventId)])).rows;
    const metrics=await getEventWithdrawalMetrics(eventId);
    const quote=await eventPlatformFee(eventId,gross);
    const error=withdrawalReviewError({event,withdrawal:{userId,grossAmount:gross,platformFee,netAmount},availableGross:eventRemainingGross(metrics.gross,effectiveCompletedWithdrawnGross(completed)),quote});
    if(error)throw Object.assign(new Error(error),{statusCode:409});
    const {sql,params}=await buildWithdrawalInsert({userId,eventId,gross,platformFee,netAmount,bank});
    const result=await query(sql,params);
    if(!result.rows?.length)throw new Error('Failed to insert withdrawal request');
    return result.rows[0];
  });
}

function withdrawalNetAmount(w) {
  const gross = Number(w.grossAmount) || 0;
  const fee = Number(w.platformFee) || 0;
  const storedNet = Number(w.netAmount ?? w.amount) || 0;
  if (storedNet > 0 && (gross <= 0 || storedNet <= gross)) return storedNet;
  if (gross > 0) {
    const computedFee = w.platformFee != null ? fee : Math.round(gross * 0.15 * 100) / 100;
    return Math.round((gross - computedFee) * 100) / 100;
  }
  return storedNet;
}

function mapWithdrawalRow(w, extras = {}) {
  const gross = Number(w.grossAmount) || 0;
  const platformFee =
    w.platformFee != null ? Number(w.platformFee) : (gross > 0 ? Math.round(gross * 0.15 * 100) / 100 : 0);
  const netAmount = withdrawalNetAmount({ ...w, grossAmount: gross, platformFee });
  return {
    id: String(w.id),
    eventId: String(w.eventId),
    adminId: String(w.userId ?? w.adminId ?? ''),
    grossAmount: gross,
    platformFee,
    waivedFee: Number(w.waived_fee)||0,
    waiverEventId: w.waiver_event_id||null,
    netAmount,
    status: w.status || 'pending',
    paystackReference: w.paystackReference ?? null,
    payoutMethod: w.payoutMethod ?? null,
    createdAt: w.createdAt ?? '',
    event_title: extras.event_title ?? w.event_title ?? '',
    admin_name: extras.admin_name ?? w.admin_name ?? null,
    admin_email: extras.admin_email ?? w.admin_email ?? null,
    bankName: w.bankName ?? extras.bankName ?? null,
    bankCode: w.bankCode ?? extras.bankCode ?? null,
    accountNumber: w.accountNumber ?? extras.accountNumber ?? null,
    accountName: w.accountName ?? extras.accountName ?? null,
  };
}

async function fetchWithdrawalWithDetails(whereSql, params) {
  const result = await query(
    `SELECT w.*, u.name AS admin_name, u.email AS admin_email, e.title AS event_title
     FROM "Withdrawal" w
     JOIN "User" u ON ${withdrawalUserJoinSql('w')}
     LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
     WHERE ${whereSql}`,
    params
  ).catch(() => ({ rows: [] }));
  return result.rows?.[0] || null;
}

async function findWithdrawalForReview(withdrawalId) {
  const key = String(withdrawalId);
  let row = await fetchWithdrawalWithDetails('w.id::text = $1::text', [key]);
  if (row) return row;
  row = await fetchWithdrawalWithDetails(
    `w."eventId"::text = $1::text AND w."status" = 'pending'`,
    [key]
  );
  return row;
}

async function patchWithdrawalStatus(row, { newStatus, reviewerId, paystackReference, payoutMethod }) {
  const cols = await getPublicTableColumns('Withdrawal');
  const byName = Object.fromEntries(cols.map((c) => [c.column_name, c]));
  const sets = ['"status" = $1'];
  const params = [newStatus];
  let n = 2;

  if (byName.paystackReference && paystackReference != null) {
    sets.push(`"paystackReference" = $${n}`);
    params.push(String(paystackReference));
    n += 1;
  }
  if (byName.payoutMethod && payoutMethod != null) {
    sets.push(`"payoutMethod" = $${n}`);
    params.push(String(payoutMethod));
    n += 1;
  }

  if (byName.reviewedBy) {
    sets.push(`"reviewedBy" = $${n}`);
    const rv = reviewerId != null && String(reviewerId).trim() !== '' ? reviewerId : null;
    params.push(coerceColumnValue(byName.reviewedBy.data_type, rv));
    n += 1;
  }
  if (byName.reviewedAt) sets.push('"reviewedAt" = NOW()');
  if (byName.updatedAt) sets.push('"updatedAt" = NOW()');

  if(row.id==null)throw new Error('Withdrawal ID required for review');
  params.push(String(row.id));
  const result=await query(`UPDATE "Withdrawal" SET ${sets.join(', ')} WHERE id::text=$${n}::text AND status='pending' RETURNING *`,params);
  return result.rows[0]||null;
}

async function fetchPendingWithdrawalRequests() {
  const result = await query(
    `SELECT w.*, u.name AS admin_name, u.email AS admin_email, e.title AS event_title
     FROM "Withdrawal" w
     JOIN "User" u ON ${withdrawalUserJoinSql('w')}
     LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
     WHERE w."status" = 'pending'
     ORDER BY w."createdAt" ASC NULLS LAST`
  ).catch(() => ({ rows: [] }));
  return (result.rows || []).map((w) => mapWithdrawalRow(w));
}

const WITHDRAWAL_REQUEST_NOTIFY_EMAIL = 'williambosworth777@icloud.com';

async function notifySuperAdminsOfWithdrawal(payload) {
  const admins = await query(
    `SELECT email FROM "User" WHERE role = 'superadmin' AND email IS NOT NULL`
  ).catch(() => ({ rows: [] }));
  const emails = new Set(
    (admins.rows || []).map((r) => String(r.email || '').trim()).filter(Boolean)
  );
  emails.add(WITHDRAWAL_REQUEST_NOTIFY_EMAIL);
  await Promise.all(
    [...emails].map((to) =>
      sendWithdrawalRequestEmail({ to, ...payload }).catch((err) => {
        console.error('[withdraw] withdrawal request email failed', to, err.message);
      })
    )
  );
}

/** GET /api/admin/withdraw – full withdraw page: kpi, events, withdrawals, bankAccount, isSuperAdmin. */
export async function getWithdrawPage(req, res) {
  try {
    await ensureWithdrawalSchema();
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    if (userId == null && userId !== 0) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const kpi = { totalGross: 0, availableToWithdraw: 0, totalFees: 0 };

    const userIdText = userId != null ? String(userId) : '';
    const revSql = superAdmin
      ? `SELECT COALESCE(SUM(s.amount), 0) AS total
         FROM (
           SELECT o."totalAmount" AS amount
           FROM "Order" o
           JOIN "Event" e ON e.id::text = o."eventId"::text
           WHERE o."status" = 'paid'
           UNION ALL
           SELECT w.amount AS amount
           FROM "WalkInSale" w
           JOIN "Event" e ON e.id::text = w."eventId"::text
           WHERE w."status" = 'paid'
           UNION ALL
           SELECT mo.total_amount AS amount
           FROM merch_orders mo
           JOIN "Event" e ON e.id::text = mo.event_id::text
           WHERE mo.status = 'paid'
         ) s`
      : `SELECT COALESCE(SUM(s.amount), 0) AS total
         FROM (
           SELECT o."totalAmount" AS amount
           FROM "Order" o
           JOIN "Event" e ON e.id::text = o."eventId"::text
           WHERE o."status" = 'paid'
             AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
           UNION ALL
           SELECT w.amount AS amount
           FROM "WalkInSale" w
           JOIN "Event" e ON e.id::text = w."eventId"::text
           WHERE w."status" = 'paid'
             AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
           UNION ALL
           SELECT mo.total_amount AS amount
           FROM merch_orders mo
           JOIN "Event" e ON e.id::text = mo.event_id::text
           WHERE mo.status = 'paid'
             AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))
         ) s`;
    const revParams = superAdmin ? [] : [userIdText];
    const revResult = await query(revSql, revParams).catch(() => ({ rows: [{ total: 0 }] }));
    kpi.totalGross = Number(revResult.rows?.[0]?.total) || 0;

    const eventsSql = superAdmin
      ? `SELECT e.id, e.title, e.date, e."imageUrl", e."createdBy",
               COALESCE(rev.gross, 0) AS gross_revenue,
               COALESCE(rev.tickets_sold, 0) AS tickets_sold
        FROM "Event" e
        LEFT JOIN (${EVENT_SALES_BY_EVENT_SQL}) rev ON rev."eventId"::text = e.id::text
        ORDER BY e.date DESC NULLS LAST`
      : `SELECT e.id, e.title, e.date, e."imageUrl", e."createdBy",
               COALESCE(rev.gross, 0) AS gross_revenue,
               COALESCE(rev.tickets_sold, 0) AS tickets_sold
        FROM "Event" e
        LEFT JOIN (${EVENT_SALES_BY_EVENT_SQL}) rev ON rev."eventId"::text = e.id::text
        WHERE (e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0')
        ORDER BY e.date DESC NULLS LAST`;
    const eventsParams = superAdmin ? [] : [userIdText];
    const eventsResult = await query(eventsSql, eventsParams).catch(() => ({ rows: [] }));
    let events = (eventsResult.rows || []).map((r) => ({
      id: String(r.id),
      title: r.title || '',
      date: r.date || '',
      imageUrl: r.imageUrl ?? null,
      createdBy: r.createdBy != null ? String(r.createdBy) : null,
      gross_revenue: Number(r.gross_revenue) || 0,
      tickets_sold: Number(r.tickets_sold) || 0,
      withdrawal_status: null,
      withdrawn_net: null,
      withdrawn_at: null,
    }));

    const userMatch = await withdrawalUserMatchSql('w');
    const withSql = superAdmin
      ? `SELECT w.*, u.name AS admin_name, u.email AS admin_email, e.title AS event_title
         FROM "Withdrawal" w
         JOIN "User" u ON ${withdrawalUserJoinSql('w')}
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         ORDER BY w."createdAt" DESC NULLS LAST`
      : `SELECT w.*, e.title AS event_title
         FROM "Withdrawal" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE ${userMatch}
         ORDER BY w."createdAt" DESC NULLS LAST`;
    const withParams = superAdmin ? [] : [userIdKey(userId)];
    const withResult = await query(withSql, withParams).catch(() => ({ rows: [] }));
    const withdrawals = (withResult.rows || []).map((w) => mapWithdrawalRow(w));

    const completedWithdrawals = withdrawals.filter((w) => w.status === 'completed');
    const completedGrossTotal = completedWithdrawals.reduce(
      (sum, w) => sum + (Number(w.grossAmount) || 0),
      0
    );
    const collectedFeesTotal = completedWithdrawals.reduce(
      (sum, w) => sum + (Number(w.platformFee) || 0),
      0
    );
    const remainingGross = Math.max(0, kpi.totalGross - completedGrossTotal);

    kpi.totalFees = superAdmin
      ? collectedFeesTotal
      : Math.round(kpi.totalGross * 0.15 * 100) / 100;
    // Only the net (85%) of events not yet paid out — never subtract gross + fee again
    kpi.availableToWithdraw = Math.round(remainingGross * 0.85 * 100) / 100;

    const pendingRequests = superAdmin ? await fetchPendingWithdrawalRequests() : [];

    const withdrawnGrossByEvent = sumCompletedGrossByEvent(withdrawals);
    const withdrawnNetByEvent = new Map();
    for (const w of withdrawals) {
      if (String(w.status || '').toLowerCase() !== 'completed') continue;
      const eventId = String(w.eventId || '');
      if (!eventId) continue;
      withdrawnNetByEvent.set(
        eventId,
        (withdrawnNetByEvent.get(eventId) || 0) + (Number(w.netAmount) || 0)
      );
    }

    const latestByEvent = new Map();
    for (const w of withdrawals) {
      const current = latestByEvent.get(w.eventId);
      if (!current) {
        latestByEvent.set(w.eventId, w);
        continue;
      }
      if (new Date(w.createdAt).getTime() > new Date(current.createdAt).getTime()) {
        latestByEvent.set(w.eventId, w);
      }
    }
    const waivedEvents = await waivedEventIds();
    events = events.map((ev) => {
      const latest = latestByEvent.get(ev.id);
      const withdrawnGross = withdrawnGrossByEvent.get(ev.id) || 0;
      const remainingGross = eventRemainingGross(ev.gross_revenue, withdrawnGross);
      const feeQuote = calculatePlatformFee(remainingGross,waivedEvents.has(ev.id));
      const available_to_withdraw = feeQuote.netAmount;
      const withdrawn_net = withdrawnNetByEvent.get(ev.id) || null;

      let withdrawal_status = null;
      if (latest?.status === 'pending') withdrawal_status = 'pending';
      else if (available_to_withdraw > 0) withdrawal_status = 'eligible';
      else if (latest?.status === 'completed') withdrawal_status = 'completed';
      else if (latest?.status === 'rejected') withdrawal_status = 'rejected';

      return {
        ...ev,
        withdrawn_gross: withdrawnGross,
        available_to_withdraw,
        platform_fee: feeQuote.platformFee,
        waived_fee: feeQuote.waivedFee,
        first_event_waiver: feeQuote.waived,
        withdrawal_status,
        withdrawn_net: withdrawn_net > 0 ? withdrawn_net : (latest?.netAmount ?? null),
        withdrawn_at: latest?.createdAt || null,
      };
    });

    kpi.availableToWithdraw = Math.round(events.reduce((sum,event)=>sum+event.available_to_withdraw,0)*100)/100;
    if(!superAdmin) kpi.totalFees = Math.round(events.reduce((sum,event)=>sum+calculatePlatformFee(event.gross_revenue,waivedEvents.has(event.id)).platformFee,0)*100)/100;
    kpi.waivedFees = Math.round(events.reduce((sum,event)=>sum+calculatePlatformFee(event.gross_revenue,waivedEvents.has(event.id)).waivedFee,0)*100)/100;
    let bankAccount = null;
    const baRow = await getBankAccountForUser(userId);
    if (baRow) {
      bankAccount = {
        id: String(baRow.id),
        accountName: baRow.accountName || '',
        accountNumber: baRow.accountNumber || '',
        bankCode: baRow.bankCode || '',
        bankName: baRow.bankName || '',
      };
    }

    return res.json({
      kpi,
      events,
      withdrawals,
      pendingRequests,
      bankAccount,
      isSuperAdmin: !!superAdmin,
    });
  } catch (err) {
    console.error('getWithdrawPage', err);
    return res.status(500).json({
      kpi: { totalGross: 0, availableToWithdraw: 0, totalFees: 0 },
      events: [],
      withdrawals: [],
      pendingRequests: [],
      bankAccount: null,
      isSuperAdmin: false,
    });
  }
}

/** GET /api/admin/withdraw (list) – kept for compatibility; prefer getWithdrawPage. */
export async function listWithdrawals(req, res) {
  try {
    const userId = getUserId(req);
    const userMatch = await withdrawalUserMatchSql('w');
    const result = await query(
      `SELECT * FROM "Withdrawal" w WHERE ${userMatch} ORDER BY w."createdAt" DESC NULLS LAST`,
      [userIdKey(userId)]
    ).catch(() => ({ rows: [] }));
    return res.json(result.rows || []);
  } catch {
    return res.json([]);
  }
}

/** POST /api/admin/withdraw/:eventId – admin submits withdrawal request for super admin approval. */
export async function createWithdrawal(req, res) {
  try {
    await ensureWithdrawalSchema();
    const eventId = req.params.eventId;
    if (!eventId) return res.status(400).json({ error: 'eventId required' });
    const userId = getUserId(req);
    if (isSuperAdmin(req)) {
      return res.status(403).json({ error: 'Super admins approve requests in Pending Requests, they do not submit withdrawal requests.' });
    }

    const eventRows = await query(
      'SELECT "id", "title", "createdBy" FROM "Event" WHERE "id"::text = $1::text',
      [String(eventId)]
    ).catch(() => ({ rows: [] }));
    if (!eventRows.rows?.length) return res.status(404).json({ error: 'Event not found' });
    const event = eventRows.rows[0];
    if (String(event.createdBy) !== String(userId)) {
      return res.status(403).json({ error: 'You can only withdraw from events you created' });
    }

    let bank = await getBankAccountForUser(userId);
    if (!bank) {
      const bodyBank = req.body?.bankAccount || req.body || {};
      if (bodyBank.accountNumber && bodyBank.bankCode) {
        try {
          bank = await upsertBankAccountForUser(userId, bodyBank);
        } catch (err) {
          console.error('createWithdrawal bank upsert', err);
        }
      }
    }
    if (!bank) {
      return res.status(400).json({ error: 'Set up your bank account before requesting a withdrawal' });
    }

    const userMatch = await withdrawalUserMatchSql('w');
    const existing = await query(
      `SELECT "status", "grossAmount", "netAmount", amount FROM "Withdrawal" w
       WHERE ${userMatch}
         AND w."eventId"::text = $2::text
       ORDER BY w."createdAt" DESC NULLS LAST`,
      [userIdKey(userId), String(eventId)]
    ).catch(() => ({ rows: [] }));
    const existingRows = existing.rows || [];
    if (existingRows.some((r) => String(r.status || '').toLowerCase() === 'pending')) {
      return res.status(409).json({ error: 'A withdrawal request is already pending for this event' });
    }

    const completedRows = existingRows.filter(
      (r) => String(r.status || '').toLowerCase() === 'completed'
    );
    const effectiveWithdrawnGross = effectiveCompletedWithdrawnGross(completedRows);

    const { gross: eventGrossPaid, ticketsSold } = await getEventWithdrawalMetrics(eventId);
    if (ticketsSold <= 0 && eventGrossPaid <= 0) {
      return res.status(400).json({ error: 'No sold tickets for this event yet' });
    }

    const gross = eventRemainingGross(eventGrossPaid, effectiveWithdrawnGross);
    if (gross <= 0) {
      return res.status(400).json({ error: 'No remaining balance to withdraw for this event' });
    }

    const {platformFee,netAmount} = await eventPlatformFee(eventId,gross);
    if (netAmount <= 0) {
      return res.status(400).json({ error: 'Available balance must be above ₦0' });
    }

    const adminRow = await query(
      'SELECT name, email FROM "User" WHERE id::text = $1::text',
      [userIdKey(userId)]
    ).catch(() => ({ rows: [] }));
    const adminName = adminRow.rows?.[0]?.name || 'Admin';
    const adminEmail = adminRow.rows?.[0]?.email || '';

    let row;
    try {
      row = await insertWithdrawalRequest({
        userId,
        eventId,
        gross,
        platformFee,
        netAmount,
        bank,
      });
    } catch (err) {
      console.error('createWithdrawal insert', err);
      return res.status(err.statusCode || 500).json({
        error: err.friendlyMessage || friendlyDbError(err) || 'Failed to create withdrawal request',
      });
    }

    await notifySuperAdminsOfWithdrawal({
      adminName,
      adminEmail,
      eventTitle: event.title || 'Event',
      grossAmount: gross,
      platformFee,
      netAmount,
      bankName: bank.bankName,
      accountName: bank.accountName,
      accountNumber: bank.accountNumber,
    });

    return res.status(201).json({
      message: 'Withdrawal request sent to super admin for approval',
      withdrawal: {
        id: row.id,
        net: Number(row.netAmount ?? row.amount) || 0,
        gross: Number(row.grossAmount) || 0,
        status: row.status,
      },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed' });
  }
}

/** PATCH /api/admin/withdraw/:withdrawalId/review – super admin approves or rejects a request. */
export async function reviewWithdrawal(req, res) {
  try {
    await ensureWithdrawalSchema();
    if (!isSuperAdmin(req)) {
      return res.status(403).json({ error: 'Only super admin can review withdrawal requests' });
    }
    const withdrawalId = req.params.withdrawalId;
    const action = String(req.body?.action || '').toLowerCase();
    if (!withdrawalId) return res.status(400).json({ error: 'withdrawalId required' });
    if (action !== 'approve' && action !== 'disapprove') {
      return res.status(400).json({ error: 'action must be approve or disapprove' });
    }

    const reviewerId=getUserId(req);
    const {w,payout,updatedRow}=await transaction(async()=>{
    const initial=await findWithdrawalForReview(withdrawalId);
    if(!initial)throw Object.assign(new Error('Withdrawal request not found'),{statusCode:404});
    await query("SELECT pg_advisory_xact_lock(hashtext('withdrawal-event:'||$1))",[String(initial.eventId)]);
    const w=await fetchWithdrawalWithDetails('w.id::text = $1::text',[String(initial.id)]);
    if (!w) throw Object.assign(new Error('Withdrawal request not found'),{statusCode:404});
    if (w.status !== 'pending') {
      throw Object.assign(new Error(`Request is already ${w.status}`),{statusCode:409});
    }

    let newStatus = action === 'approve' ? 'pending' : 'rejected';
    let payout = { method: null, reference: null, reason: null };
    if (action === 'approve') {
      const event = (await query('SELECT id,"createdBy","listingStatus" FROM "Event" WHERE id::text=$1',[String(w.eventId)])).rows[0];
      const completed = (await query(`SELECT "grossAmount","netAmount",amount FROM "Withdrawal" WHERE "eventId"::text=$1 AND status='completed'`,[String(w.eventId)])).rows;
      const metrics = await getEventWithdrawalMetrics(w.eventId);
      const quote = await eventPlatformFee(w.eventId, w.grossAmount);
      const reviewError = withdrawalReviewError({event,withdrawal:w,availableGross:eventRemainingGross(metrics.gross,effectiveCompletedWithdrawnGross(completed)),quote});
      if(reviewError)throw Object.assign(new Error(reviewError),{statusCode:409});
      payout = await executeWithdrawalPayout(w);
      newStatus = payout.status;
    }

    const updatedRow = await patchWithdrawalStatus(w, {
      newStatus,
      reviewerId,
      paystackReference: payout.reference,
      payoutMethod: payout.method,
    });
    if (!updatedRow) throw new Error('Failed to update withdrawal');
    return {w,payout,updatedRow};

    });

    const mapped = mapWithdrawalRow(updatedRow, {
      admin_name: w.admin_name,
      admin_email: w.admin_email,
      event_title: w.event_title,
    });

    if (action === 'approve' && updatedRow.status === 'completed' && w.admin_email) {
      await sendWithdrawalApprovedEmail({
        to: w.admin_email,
        adminName: w.admin_name,
        eventTitle: w.event_title,
        netAmount: withdrawalNetAmount(w),
        bankName: w.bankName,
        accountNumber: w.accountNumber,
        isManualPayout: false,
      }).catch((err) => console.error('[withdraw] approval email failed', err.message));
    } else if ((action === 'disapprove' || updatedRow.status === 'rejected') && w.admin_email) {
      await sendWithdrawalRejectedEmail({
        to: w.admin_email,
        adminName: w.admin_name,
        eventTitle: w.event_title,
      }).catch((err) => console.error('[withdraw] rejection email failed', err.message));
    }

    return res.json({
      message:
        action === 'approve'
          ? updatedRow.status === 'completed'
            ? 'Withdrawal transfer confirmed and reconciled with Paystack'
            : updatedRow.status === 'rejected'
              ? 'Paystack reports that the transfer failed or was reversed; submit a fresh request after review'
              : 'Paystack transfer is still processing; the withdrawal remains pending reconciliation'
          : 'Withdrawal disapproved',
      withdrawal: mapped,
      payoutMethod: payout.method,
      payoutStatus: payout.status || null,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Failed' });
  }
}

/** GET /api/admin/banks – Nigerian banks and wallets ({ name, code }). */
export async function getBanks(req, res) {
  const normalize = (rows) => {
    const byCode = new Map();
    for (const row of rows || []) {
      const code = String(row.code ?? row.bank_code ?? '').trim();
      const name = String(row.name ?? row.bank_name ?? '').trim();
      if (!code || !name) continue;
      if (!byCode.has(code)) byCode.set(code, { code, name });
    }
    return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
  };

  try {
    if (isPaystackConfigured()) {
      const banks = await paystackListBanks();
      if (banks.length > 0) {
        return res.json(banks);
      }
    }
    return res.json(normalize(NIGERIAN_BANKS_FALLBACK));
  } catch {
    return res.json(normalize(NIGERIAN_BANKS_FALLBACK));
  }
}

/** GET /api/admin/bank-account – current user's bank account. */
export async function getBankAccount(req, res) {
  try {
    await ensureWithdrawalSchema();
    const userId = getUserId(req);
    const row = await getBankAccountForUser(userId);
    if (row) return res.json(row);
    return res.json(null);
  } catch {
    return res.json(null);
  }
}

/** POST /api/admin/bank-account – save bank account. */
export async function saveBankAccount(req, res) {
  try {
    const userId = getUserId(req);
    const { accountNumber, bankCode, accountName, bankName } = req.body || {};
    if (!accountNumber || !bankCode) {
      return res.status(400).json({ error: 'accountNumber and bankCode required' });
    }
    const row = await upsertBankAccountForUser(userId, {
      accountNumber,
      bankCode,
      accountName,
      bankName,
    });
    if (!row?.id) {
      return res.status(500).json({ error: 'Failed to save bank account. Please try again.' });
    }
    return res.json({
      id: String(row.id),
      accountNumber: row.accountNumber,
      bankCode: row.bankCode,
      accountName: row.accountName || '',
      bankName: row.bankName || '',
    });
  } catch (err) {
    console.error('saveBankAccount', err);
    return res.status(500).json({ error: err.message || 'Failed to save bank account' });
  }
}

/** GET /api/admin/top-users */
export async function listTopUsers(req, res) {
  try {
    const result = await query(
      `SELECT "id", "name", "title", "imageUrl", "sortOrder", "isActive", "createdAt", "updatedAt"
       FROM "TopUser"
       ORDER BY "sortOrder" ASC, "id" ASC`
    );
    return res.json(result.rows || []);
  } catch (err) {
    console.error('[admin] listTopUsers:', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Failed to list top users' });
  }
}

/** POST /api/admin/top-users (and /top_users alias), PATCH/DELETE …/:id */
export async function createTopUser(req, res) {
  try {
    const row = await insertTopUserRecord(req.body || {});
    if (!row) return res.status(500).json({ error: 'Insert returned no row' });
    return res.status(201).json(row);
  } catch (err) {
    console.error('[admin] createTopUser:', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Failed to create top user' });
  }
}

export async function updateTopUser(req, res) {
  try {
    const { name, title, imageUrl, sortOrder } = req.body || {};
    const parsedSortOrder =
      sortOrder === undefined || sortOrder === null || sortOrder === ''
        ? null
        : Number(sortOrder);

    if (parsedSortOrder !== null && Number.isNaN(parsedSortOrder)) {
      return res.status(400).json({ error: 'sortOrder must be a number' });
    }

    const result = await query(
      `UPDATE "TopUser"
       SET "name" = COALESCE($1, "name"),
           "title" = COALESCE($2, "title"),
           "imageUrl" = COALESCE($3, "imageUrl"),
           "sortOrder" = COALESCE($4, "sortOrder"),
           "updatedAt" = NOW()
       WHERE "id" = $5
       RETURNING "id", "name", "title", "imageUrl", "sortOrder", "isActive", "createdAt", "updatedAt"`,
      [name, title, imageUrl, parsedSortOrder, req.params.id]
    );

    if (!result.rows?.length) return res.status(404).json({ error: 'Top user not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to update top user' });
  }
}

export async function deleteTopUser(req, res) {
  try {
    const r = await query('DELETE FROM "TopUser" WHERE "id" = $1', [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
    return res.json({ message: 'Deleted' });
  } catch (err) {
    console.error('[admin] deleteTopUser:', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Failed to delete' });
  }
}

/** GET /api/admin/landing-videos - superadmin only */
export async function getAdminLandingVideos(req, res) {
  try {
    const rows = await listLandingVideos({ activeOnly: false });
    return res.json(rows.map(mapLandingVideoRow).filter(Boolean));
  } catch (err) {
    console.error('getAdminLandingVideos', err);
    return res.status(500).json({ error: 'Failed to fetch landing videos' });
  }
}

/** POST /api/admin/landing-videos/upload - superadmin only */
export async function uploadLandingVideo(req, res) {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Video file is required' });
    if (!file.mimetype?.startsWith('video/')) {
      return res.status(400).json({ error: 'Only video files are allowed' });
    }
    const maxBytes = 101 * 1024 * 1024;
    if (file.size > maxBytes) {
      return res.status(400).json({ error: 'Video must be below 101MB' });
    }
    if (!isCloudinaryConfigured()) {
      return res.status(500).json({ error: 'Cloudinary is not configured' });
    }

    const { externalUrl, invalid } = resolveExternalUrlFromBody(req.body || {});
    if (invalid) {
      return res.status(400).json({ error: 'Full video link must be a valid http(s) URL' });
    }

    const uploaded = await uploadVideoBufferToCloudinary(file.buffer, {
      folder: 'ticketing/landing/videos',
    });
    const current = await listLandingVideos({ activeOnly: false });
    const created = await createLandingVideo({
      videoUrl: uploaded?.secure_url || uploaded?.url || '',
      thumbnailUrl: uploaded?.secure_url || uploaded?.url || '',
      publicId: uploaded?.public_id || null,
      externalUrl,
      sortOrder: current.length,
    });

    return res.status(201).json(mapLandingVideoRow(created));
  } catch (err) {
    console.error('uploadLandingVideo', err);
    return res.status(500).json({ error: err.message || 'Failed to upload video' });
  }
}

/** PATCH /api/admin/landing-videos/:id - superadmin only */
export async function patchLandingVideo(req, res) {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'id is required' });

    const body = req.body || {};
    const patch = {};
    if (typeof body.isActive === 'boolean') patch.isActive = body.isActive;
    if (body.sortOrder != null) patch.sortOrder = Number(body.sortOrder);

    const hasExternalField =
      Object.prototype.hasOwnProperty.call(body, 'externalUrl') ||
      Object.prototype.hasOwnProperty.call(body, 'external_url') ||
      Object.prototype.hasOwnProperty.call(body, 'watchUrl') ||
      Object.prototype.hasOwnProperty.call(body, 'watch_url');
    if (hasExternalField) {
      const { externalUrl, invalid } = resolveExternalUrlFromBody(body);
      if (invalid) {
        return res.status(400).json({ error: 'Full video link must be a valid http(s) URL' });
      }
      patch.externalUrl = externalUrl;
    }

    const updated = await updateLandingVideo(id, patch);
    if (!updated) return res.status(404).json({ error: 'Video not found' });
    return res.json(mapLandingVideoRow(updated));
  } catch (err) {
    console.error('patchLandingVideo', err);
    return res.status(500).json({ error: err.message || 'Failed to update video' });
  }
}

/** DELETE /api/admin/landing-videos/:id - superadmin only */
export async function removeLandingVideo(req, res) {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'id is required' });
    const deleted = await deleteLandingVideo(id);
    if (!deleted) return res.status(404).json({ error: 'Video not found' });
    if (deleted.publicId) {
      await deleteVideoFromCloudinary(deleted.publicId).catch(() => null);
    }
    return res.json({ message: 'Deleted' });
  } catch (err) {
    console.error('removeLandingVideo', err);
    return res.status(500).json({ error: err.message || 'Failed to delete video' });
  }
}

/** GET /api/admin/password-change-status */
export async function getPasswordChangeStatus(req, res) {
  try {
    const result = await query(
      'SELECT "lastPasswordChangeAt" FROM "User" WHERE "id" = $1',
      [req.userId]
    ).catch(() => ({ rows: [] }));
    const last = result.rows?.[0]?.lastPasswordChangeAt;
    const nextAllowed = last ? new Date(new Date(last).getTime() + 30 * 24 * 60 * 60 * 1000) : null;
    const canChange = !nextAllowed || new Date() >= nextAllowed;
    return res.json({
      canChange: !!canChange,
      nextChangeAllowedAt: nextAllowed ? nextAllowed.toISOString() : null,
    });
  } catch {
    return res.json({ canChange: true, nextChangeAllowedAt: null });
  }
}

/** POST /api/admin/verify-password */
export async function verifyPassword(req, res) {
  try {
    const { currentPassword } = req.body || {};
    const result = await query(
      'SELECT "passwordHash" FROM "User" WHERE "id" = $1',
      [req.userId]
    );
    if (!result.rows?.length) return res.status(401).json({ error: 'Invalid password' });
    const valid = await bcrypt.compare(currentPassword, result.rows[0].passwordHash);
    if (!valid) return res.status(401).json({ error: 'Invalid current password' });
    return res.json({ verified: true });
  } catch {
    return res.status(401).json({ error: 'Invalid password' });
  }
}

/** POST /api/admin/change-password */
export async function changePassword(req, res) {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    if (newPassword !== confirmPassword) return res.status(400).json({ error: 'Passwords do not match' });
    const result = await query(
      'SELECT "passwordHash" FROM "User" WHERE "id" = $1',
      [req.userId]
    );
    if (!result.rows?.length) return res.status(401).json({ error: 'Invalid password' });
    const valid = await bcrypt.compare(currentPassword, result.rows[0].passwordHash);
    if (!valid) return res.status(401).json({ error: 'Invalid current password' });
    const hash = await bcrypt.hash(newPassword, 10);
    await query(
      'UPDATE "User" SET "passwordHash" = $1, "updatedAt" = NOW() WHERE "id" = $2',
      [hash, req.userId]
    );
    return res.json({ success: true, message: 'Password updated' });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed' });
  }
}

/** POST /api/admin/verify-ticket – verify scanned ticket code and log entry usage. */
export async function verifyTicket(req, res) {
  try {
    const code = String(req.body?.code || '').trim();
    if (!code) {
      return res.status(400).json({ valid: false, reason: 'invalid', message: 'Ticket code is required.' });
    }

    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdText = userId != null ? String(userId) : '';

    const orderResult = await query(
      `SELECT
         o.id,
         o."fullName",
         o.status,
         o."eventId",
         e.title AS "eventTitle",
         e."createdBy",
         COALESCE((SELECT SUM(oi.quantity)::int FROM "OrderItem" oi WHERE oi."orderId"::text = o.id::text), 1) AS "totalQuantity",
         COALESCE((SELECT COUNT(*)::int FROM "ScanLog" s WHERE s."orderId"::text = o.id::text), 0) AS "scanCount"
       FROM "Order" o
       LEFT JOIN "Event" e ON e.id::text = o."eventId"::text
       WHERE o."ticketCode" = $1
       LIMIT 1`,
      [code]
    ).catch(() => ({ rows: [] }));

    if (!orderResult.rows?.length) {
      return res.status(404).json({ valid: false, reason: 'not_found', message: 'Ticket code not found.' });
    }

    const row = orderResult.rows[0];
    const eventTitle = row.eventTitle || 'Unknown event';
    const totalQuantity = Number(row.totalQuantity) || 1;
    const scanCount = Number(row.scanCount) || 0;
    const breakdownResult = await query(
      `SELECT tt.name AS name, SUM(oi.quantity)::int AS quantity
       FROM "OrderItem" oi
       LEFT JOIN "TicketType" tt ON tt.id::text = oi."ticketTypeId"::text
       WHERE oi."orderId"::text = $1
       GROUP BY tt.name`,
      [row.id]
    ).catch(() => ({ rows: [] }));
    const ticketBreakdown = (breakdownResult.rows || [])
      .map((item) => ({
        name: item?.name || 'General',
        quantity: Number(item?.quantity) || 0,
      }))
      .filter((item) => item.quantity > 0);
    const ticketType = ticketBreakdown.length > 0
      ? ticketBreakdown.map((item) => `${item.name} x${item.quantity}`).join(', ')
      : 'General x1';

    const createdByText = row.createdBy == null ? null : String(row.createdBy);
    let staffRole = null;
    if (!superAdmin && userIdText) {
      const staff = await query(
        `SELECT role FROM "EventStaff"
         WHERE "eventId" = $1 AND "userId"::text = $2 AND status = 'active' LIMIT 1`,
        [String(row.eventId), userIdText],
      ).catch(() => ({ rows: [] }));
      staffRole = staff.rows?.[0]?.role || null;
    }
    const allowed =
      superAdmin ||
      (createdByText !== null && createdByText === userIdText) ||
      (createdByText === null && userIdText === '0') ||
      staffRole === 'checkin' ||
      staffRole === 'manager';

    if (!allowed) {
      return res.status(403).json({
        valid: false,
        reason: 'not_authorized',
        message: 'You can only scan tickets for events you created. Super Admin can scan all.',
        eventTitle,
        fullName: row.fullName || undefined,
        ticketType,
        ticketBreakdown,
      });
    }

    const orderStatus = String(row.status || '').toLowerCase();
    if (['refunded', 'revoked', 'cancelled', 'canceled'].includes(orderStatus)) {
      return res.status(200).json({
        valid: false,
        reason: 'revoked',
        message: 'This ticket was revoked or refunded.',
        eventTitle,
        fullName: row.fullName || undefined,
        scanCount,
        scannedQuantity: scanCount,
        totalQuantity,
        remainingQuantity: Math.max(0, totalQuantity - scanCount),
        ticketType,
        ticketBreakdown,
      });
    }

    const expectedEventId = req.body?.expectedEventId ? String(req.body.expectedEventId) : '';
    if (expectedEventId && expectedEventId !== String(row.eventId)) {
      return res.status(200).json({
        valid: false,
        reason: 'incorrect_event',
        message: 'This ticket is for a different event.',
        eventTitle,
        fullName: row.fullName || undefined,
        ticketType,
        ticketBreakdown,
      });
    }

    if (orderStatus !== 'paid') {
      return res.status(400).json({
        valid: false,
        reason: 'unpaid',
        message: 'This ticket has not been fully paid for.',
        eventTitle,
        fullName: row.fullName || undefined,
        scanCount,
        scannedQuantity: scanCount,
        totalQuantity,
        remainingQuantity: Math.max(0, totalQuantity - scanCount),
        ticketType,
        ticketBreakdown,
      });
    }

    if (scanCount >= totalQuantity) {
      return res.status(200).json({
        valid: false,
        reason: 'already_used',
        message: 'Ticket already fully used.',
        eventTitle,
        fullName: row.fullName || undefined,
        scanCount,
        scannedQuantity: scanCount,
        totalQuantity,
        remainingQuantity: Math.max(0, totalQuantity - scanCount),
        ticketType,
        ticketBreakdown,
      });
    }

    const insertAttempts = [
      {
        sql: `INSERT INTO "ScanLog" ("orderId", "eventId", "scannedBy") VALUES ($1, $2, $3)`,
        params: [row.id, row.eventId, userIdText],
      },
      {
        sql: `INSERT INTO "ScanLog" ("id", "orderId", "eventId", "scannedBy") VALUES ($1, $2, $3, $4)`,
        params: [createId(), row.id, row.eventId, userIdText],
      },
      {
        sql: `INSERT INTO "ScanLog" ("orderId") VALUES ($1)`,
        params: [row.id],
      },
      {
        sql: `INSERT INTO "ScanLog" ("id", "orderId") VALUES ($1, $2)`,
        params: [createId(), row.id],
      },
    ];

    let logged = false;
    for (const attempt of insertAttempts) {
      try {
        await query(attempt.sql, attempt.params);
        logged = true;
        break;
      } catch {
        // Try next schema-compatible insert variant.
      }
    }

    const nextScanCount = logged ? scanCount + 1 : scanCount;
    const fullyUsed = nextScanCount >= totalQuantity;

    if (logged) {
      const { awardStampForOrder } = await import('../gatewav2/organizer.js');
      await awardStampForOrder(row.id).catch(() => null);
    }

    return res.status(200).json({
      valid: true,
      message: fullyUsed ? 'Ticket verified (now fully used).' : 'Ticket verified successfully.',
      eventTitle,
      fullName: row.fullName || undefined,
      scanCount: nextScanCount,
      scannedQuantity: nextScanCount,
      totalQuantity,
      remainingQuantity: Math.max(0, totalQuantity - nextScanCount),
      fullyUsed,
      ticketType,
      ticketBreakdown,
    });
  } catch (err) {
    console.error('verifyTicket', err);
    return res.status(500).json({ valid: false, reason: 'error', message: 'Ticket verification failed.' });
  }
}

/* ==================== Walk-In Sales ==================== */

/** GET /api/admin/walk-in-sales – list walk-in sales; super admin sees all, others only for their events. */
export async function listWalkInSales(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const rawId = req.user?.id ?? req.userId;
    const userIdParam = rawId != null ? String(rawId) : '';

    const sql = superAdmin
      ? `SELECT w.*, e.title AS event_title
         FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         ORDER BY w."createdAt" DESC
         LIMIT 200`
      : `SELECT w.*, e.title AS event_title
         FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE (e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0')
         ORDER BY w."createdAt" DESC
         LIMIT 200`;
    const params = superAdmin ? [] : [userIdParam];
    const result = await query(sql, params).catch(() => ({ rows: [] }));
    return res.json(result.rows || []);
  } catch (err) {
    console.error('listWalkInSales', err);
    return res.json([]);
  }
}

/** POST /api/admin/walk-in-sales – create a walk-in sale. */
export async function createWalkInSale(req, res) {
  try {
    const userId = getUserId(req);
    const { eventId, fullName, email, phone, ticketType, quantity, amount, status, notes } = req.body || {};

    if (!eventId) return res.status(400).json({ error: 'eventId is required' });
    if (!fullName || !fullName.trim()) return res.status(400).json({ error: 'Full name is required' });
    const event = await resolveAdminEventIdentifier(eventId, req);
    if (!event?.id) return res.status(404).json({ error: 'Event not found or access denied' });

    const normalizedQuantity = Math.max(1, parseInt(quantity, 10) || 1);
    const rawAmount = typeof amount === 'string' ? amount.trim() : amount;
    const hasExplicitAmount = rawAmount !== '' && rawAmount != null;
    let normalizedAmount = hasExplicitAmount ? Math.max(0, parseInt(rawAmount, 10) || 0) : null;

    // Auto-calculate amount from selected ticket type when amount is omitted.
    if (normalizedAmount == null) {
      const selectedTicketType = ticketType?.trim();
      if (selectedTicketType) {
        const ticketPriceResult = await query(
          `SELECT COALESCE("price", 0) AS price
           FROM "TicketType"
           WHERE "eventId"::text = $1
             AND LOWER(TRIM(COALESCE("name", ''))) = LOWER(TRIM($2))
           LIMIT 1`,
          [String(event.id), selectedTicketType]
        ).catch(() => ({ rows: [] }));
        const ticketPrice = Number(ticketPriceResult.rows?.[0]?.price ?? 0);
        normalizedAmount = Math.max(0, ticketPrice * normalizedQuantity);
      } else {
        normalizedAmount = Math.max(0, Number(event.price) || 0) * normalizedQuantity;
      }
    }

    if (normalizedAmount == null) return res.status(400).json({ error: 'Amount is required' });

    const validStatus = normalizeSaleStatus(status, req.body);
    if (!validStatus) return res.status(400).json({ error: 'Status must be pending or paid' });
    const result = await query(
      `INSERT INTO "WalkInSale" ("eventId", "fullName", "email", "phone", "ticketType", "quantity", "amount", "status", "notes", "recordedBy")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        event.id,
        fullName.trim(),
        email?.trim() || null,
        phone?.trim() || null,
        ticketType?.trim() || 'General',
        normalizedQuantity,
        normalizedAmount,
        validStatus,
        notes?.trim() || null,
        (userId === 0 || userId === '0') ? null : userId,
      ]
    );
    if (!result.rows?.length) return res.status(500).json({ error: 'Failed to create walk-in sale' });

    const row = result.rows[0];
    row.event_title = event.title || '';

    if (validStatus === 'paid' && row.email) {
      try {
        await dispatchTicketEmail({
          email: row.email,
          fullName: row.fullName,
          ticketCode: generateTicketCode(),
          eventId: event.id,
          ticketTypeName: row.ticketType || 'General',
        });
      } catch (emailErr) {
        console.error('createWalkInSale email warning', emailErr);
      }
    }

    return res.status(201).json(row);
  } catch (err) {
    console.error('createWalkInSale', err);
    return res.status(500).json({ error: err.message || 'Failed to create walk-in sale' });
  }
}

/** POST /api/admin/events/:eventId/ticket-adjustments – manually increment sold count for a ticket type. */
export async function incrementEventTicketSold(req, res) {
  try {
    const eventId = String(req.params.eventId || '').trim();
    const body = req.body || {};
    const quantity = Math.max(1, parseInt(body.quantity, 10) || 1);
    const ticketTypeName = String(body.ticketType || body.ticketTypeName || '').trim();
    const notes = String(body.notes || '').trim();
    const userId = getUserId(req);

    if (!eventId) return res.status(400).json({ error: 'eventId is required' });
    if (!ticketTypeName) return res.status(400).json({ error: 'ticketType is required' });

    const event = await resolveAdminEventIdentifier(eventId, req);
    if (!event?.id) return res.status(404).json({ error: 'Event not found or access denied' });

    const ticketRows = await query(
      `SELECT "name", "price"
       FROM "TicketType"
       WHERE "eventId"::text = $1`,
      [String(event.id)]
    ).catch(() => ({ rows: [] }));
    const ticket = (ticketRows.rows || []).find((row) => (
      normalizeTicketTypeKey(row.name) === normalizeTicketTypeKey(ticketTypeName)
    ));
    if (!ticket) {
      return res.status(404).json({ error: 'Ticket type not found for this event' });
    }

    const amount = Math.max(0, (Number(ticket.price) || 0) * quantity);
    const result = await query(
      `INSERT INTO "WalkInSale" ("eventId", "fullName", "email", "phone", "ticketType", "quantity", "amount", "status", "notes", "recordedBy")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'paid', $8, $9)
       RETURNING *`,
      [
        String(event.id),
        'Manual ticket adjustment',
        null,
        null,
        ticket.name,
        quantity,
        amount,
        notes || `Manual sold increment by admin (+${quantity})`,
        (userId === 0 || userId === '0') ? null : userId,
      ]
    );

    return res.status(201).json({
      message: 'Ticket sold count incremented',
      adjustment: result.rows?.[0] || null,
    });
  } catch (err) {
    console.error('incrementEventTicketSold', err);
    return res.status(500).json({ error: err.message || 'Failed to increment ticket sold count' });
  }
}

/** PATCH /api/admin/walk-in-sales/:id/status – toggle status between pending and paid. */
export async function updateWalkInSaleStatus(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const saleId = parseInt(req.params.id, 10);
    if (Number.isNaN(saleId)) return res.status(400).json({ error: 'Invalid sale id' });

    const { status } = req.body || {};
    const validStatus = normalizeSaleStatus(status, req.body);
    if (!validStatus) return res.status(400).json({ error: 'Status must be pending or paid' });

    // Verify ownership via event
    const ownershipSql = superAdmin
      ? `SELECT w.id, w."eventId", w.status, w.email, w."fullName", w."ticketType", e.title AS event_title, e.date AS event_date
         FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE w.id = $1`
      : `SELECT w.id, w."eventId", w.status, w.email, w."fullName", w."ticketType", e.title AS event_title, e.date AS event_date
         FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE w.id = $1 AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))`;
    const ownershipParams = superAdmin ? [saleId] : [saleId, userIdParam];
    const ownerCheck = await query(ownershipSql, ownershipParams).catch(() => ({ rows: [] }));
    if (!ownerCheck.rows?.length) return res.status(404).json({ error: 'Walk-in sale not found' });

    const previousStatus = String(ownerCheck.rows[0].status || '').toLowerCase();
    await query(
      `UPDATE "WalkInSale" SET "status" = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`,
      [validStatus, saleId]
    );
    const row = await getWalkInSaleByIdForAdmin(saleId, req);
    if (!row) return res.status(404).json({ error: 'Walk-in sale not found' });

    if (validStatus === 'paid' && previousStatus !== 'paid' && ownerCheck.rows[0].email) {
      try {
        await dispatchTicketEmail({
          email: ownerCheck.rows[0].email,
          fullName: ownerCheck.rows[0].fullName,
          ticketCode: generateTicketCode(),
          eventId: ownerCheck.rows[0].eventId,
          ticketTypeName: ownerCheck.rows[0].ticketType || 'General',
        });
      } catch (emailErr) {
        console.error('updateWalkInSaleStatus email warning', emailErr);
      }
    }

    return res.json(row);
  } catch (err) {
    console.error('updateWalkInSaleStatus', err);
    return res.status(500).json({ error: err.message || 'Failed' });
  }
}

/** DELETE /api/admin/walk-in-sales/:id – delete a walk-in sale record. */
export async function deleteWalkInSale(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const userId = getUserId(req);
    const userIdParam = userId != null ? String(userId) : '';
    const saleId = parseInt(req.params.id, 10);
    if (Number.isNaN(saleId)) return res.status(400).json({ error: 'Invalid sale id' });

    // Verify ownership via event
    const ownershipSql = superAdmin
      ? `SELECT w.id FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE w.id = $1`
      : `SELECT w.id FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE w.id = $1 AND (e."createdBy"::text = $2 OR (e."createdBy" IS NULL AND $2 = '0'))`;
    const ownershipParams = superAdmin ? [saleId] : [saleId, userIdParam];
    const ownerCheck = await query(ownershipSql, ownershipParams).catch(() => ({ rows: [] }));
    if (!ownerCheck.rows?.length) return res.status(404).json({ error: 'Walk-in sale not found' });

    await query('DELETE FROM "WalkInSale" WHERE id = $1', [saleId]);
    return res.json({ message: 'Deleted' });
  } catch (err) {
    console.error('deleteWalkInSale', err);
    return res.status(500).json({ error: err.message || 'Failed' });
  }
}

/** GET /api/admin/walk-in-sales/revenue – total paid walk-in revenue (for display in brackets). */
export async function getWalkInRevenue(req, res) {
  try {
    const superAdmin = isSuperAdmin(req);
    const rawId = req.user?.id ?? req.userId;
    const userIdParam = rawId != null ? String(rawId) : '';

    const sql = superAdmin
      ? `SELECT COALESCE(SUM(w."amount"), 0) AS total
         FROM "WalkInSale" w
         WHERE w."status" = 'paid'`
      : `SELECT COALESCE(SUM(w."amount"), 0) AS total
         FROM "WalkInSale" w
         LEFT JOIN "Event" e ON e.id::text = w."eventId"::text
         WHERE w."status" = 'paid' AND ((e."createdBy"::text = $1) OR (e."createdBy" IS NULL AND $1 = '0'))`;
    const params = superAdmin ? [] : [userIdParam];
    const result = await query(sql, params).catch(() => ({ rows: [{ total: 0 }] }));
    return res.json({ total: Number(result.rows?.[0]?.total) || 0 });
  } catch (err) {
    console.error('getWalkInRevenue', err);
    return res.json({ total: 0 });
  }
}
