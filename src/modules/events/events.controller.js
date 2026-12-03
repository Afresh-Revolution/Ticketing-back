import { query } from '../../shared/config/db.js';
import {
  isCloudinaryConfigured,
  uploadImageBufferToCloudinary,
  uploadVideoBufferToCloudinary,
  isEventMediaUpload,
  isVideoUpload,
  collectEventMediaUrls,
  deleteMediaUrlsFromCloudinary,
} from '../../shared/services/cloudinary.service.js';
import { eventModel } from '../event/event.model.js';
import * as merchModel from '../merch/merch.model.js';
import { loadLifecycleBatch } from '../gatewav2/lifecycleRoute.js';

async function saveEventMerch(eventId, merch) {
  if (!Array.isArray(merch)) return;
  try {
    await merchModel.replaceMerchForEvent(eventId, merch);
  } catch (err) {
    console.error('[events] merch save:', err.message);
  }
}

/** GET /api/events - list events (?trending=true&take=3)
 *  When trending=true, results are ranked by paid tickets sold (most bought first).
 */
export async function listEvents(req, res) {
  try {
    const trending = req.query.trending === 'true';
    const take = Math.min(parseInt(req.query.take, 10) || 50, 100);
    const orderBy = trending
      ? `"ticketsSold" DESC, "date" ASC`
      : `CASE
           WHEN COALESCE(e."endDate", e."date") IS NULL THEN 0
           WHEN COALESCE(e."endDate", e."date") >= CURRENT_DATE THEN 0
           ELSE 1
         END ASC,
         CASE
           WHEN COALESCE(e."endDate", e."date") IS NULL OR COALESCE(e."endDate", e."date") >= CURRENT_DATE THEN e."date"
         END ASC NULLS LAST,
         e."date" DESC`;
    const result = await query(
      `SELECT
         e."id",
         e."title",
         e."date",
         e."endDate",
         e."location",
         e."venue",
         COALESCE((
           SELECT MIN(tt.price)::int FROM "TicketType" tt WHERE tt."eventId"::text = e.id::text
         ), e."price", 0) AS "price",
         e."imageUrl",
         e."imageUrls",
         e."startTime",
         e."category",
         e."isTrending",
         e."eventType",
         e."isLive",
         COALESCE((
           SELECT SUM(oi.quantity)::int
           FROM "Order" o
           LEFT JOIN "OrderItem" oi ON oi."orderId"::text = o.id::text
           WHERE o."eventId"::text = e.id::text
             AND LOWER(COALESCE(o.status, '')) IN ('paid', 'completed', 'success')
         ), 0) AS "ticketsSold"
       FROM "Event" e
       WHERE e."isPublished" = TRUE ${trending ? 'AND e."isTrending" = TRUE' : ''}
       ORDER BY ${orderBy}
       LIMIT $1`,
      [take]
    ).catch(() => ({ rows: [] }));
    let lifecycleById = {};
    if (result.rows?.length) {
      try {
        lifecycleById = await loadLifecycleBatch(result.rows.map((row) => row.id));
      } catch (err) {
        console.error('[events] lifecycle summary:', err.message);
      }
    }
    const list = (result.rows || []).map((row) => {
      let imageUrls = [];
      if (Array.isArray(row.imageUrls)) imageUrls = row.imageUrls;
      else if (typeof row.imageUrls === 'string') {
        try {
          const parsed = JSON.parse(row.imageUrls);
          if (Array.isArray(parsed)) imageUrls = parsed;
        } catch {
          imageUrls = [];
        }
      }
      imageUrls = imageUrls.map((url) => String(url || '').trim()).filter(Boolean).slice(0, 3);
      if (!imageUrls.length && row.imageUrl) imageUrls = [String(row.imageUrl)];
      return {
      id: String(row.id),
      title: row.title,
      date: row.date,
      endDate: row.endDate ?? null,
      category: row.category,
      location: row.location,
      venue: row.venue ?? null,
      price: row.price,
      imageUrl: imageUrls[0] || row.imageUrl || null,
      imageUrls,
      startTime: row.startTime,
      isTrending: Boolean(row.isTrending),
      eventType: row.eventType ?? 'in-person',
      isLive: Boolean(row.isLive),
      ticketsSold: Number(row.ticketsSold) || 0,
      lifecycle: lifecycleById[String(row.id)] || null,
    };
    });
    return res.json(list);
  } catch {
    return res.json([]);
  }
}

/** GET /api/events/:id */
export async function getEvent(req, res) {
  try {
    const event = await eventModel.findById(req.params.id);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    return res.json({
      ...event,
      id: String(event.id),
      tickets: event.tickets || [],
      ticketTypes: event.tickets || [],
    });
  } catch (err) {
    console.error('getEvent', err);
    return res.status(500).json({ error: 'Not found' });
  }
}

/** POST /api/events/upload-image – upload event image or video to Cloudinary */
export async function uploadImage(req, res) {
  try {
    if (!isCloudinaryConfigured()) {
      return res.status(500).json({ error: 'Cloudinary is not configured on the server' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Media file is required' });
    }
    if (!isEventMediaUpload(req.file)) {
      return res.status(400).json({ error: 'Only image or video files are allowed' });
    }
    const video = isVideoUpload(req.file);
    if (!video && req.file.size > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image files must be 10 MB or smaller' });
    }
    const result = video
      ? await uploadVideoBufferToCloudinary(req.file.buffer, { folder: 'ticketing/events' })
      : await uploadImageBufferToCloudinary(req.file.buffer);
    return res.status(201).json({
      imageUrl: result.secure_url,
      publicId: result.public_id,
      resourceType: video ? 'video' : 'image',
    });
  } catch (err) {
    console.error('uploadImage', err);
    return res.status(500).json({ error: err.message || 'Media upload failed' });
  }
}

/** Resolve createdBy: null only for superadmin (id 0). Every other request must have a numeric userId from the token so the event is attributed to that admin. */
function getCreatedBy(req) {
  const raw = req.user?.id ?? req.userId;
  if (raw == null || raw === '') return null;
  const id = Number(raw);
  if (Number.isNaN(id)) return null;
  if (id === 0) return null; // superadmin synthetic id
  return id;
}

/** POST /api/events - create event (admin). Event is tied to creating admin (createdBy); super admin uses null/0. */
export async function createEvent(req, res) {
  try {
    const body = req.body || {};
    const createdBy = getCreatedBy(req);
    const isSuperAdmin = req.userRole === 'superadmin' || req.user?.id === 0 || req.user?.id === '0';

    if (!isSuperAdmin && createdBy == null) {
      return res.status(401).json({ error: 'Unauthorized: could not determine admin account for this event' });
    }

    const clientCreatedBy = body.createdBy != null && body.createdBy !== '' ? Number(body.createdBy) : null;
    if (clientCreatedBy != null && !Number.isNaN(clientCreatedBy) && clientCreatedBy !== 0) {
      if (createdBy !== null && Number(createdBy) !== clientCreatedBy) {
        return res.status(400).json({
          error: 'Account mismatch. Please log out and sign in with the admin account you want to create the event for.',
          code: 'ACCOUNT_MISMATCH',
        });
      }
    }

    const finalCreatedBy = isSuperAdmin ? null : createdBy;
    if (!isSuperAdmin && (finalCreatedBy == null || Number(finalCreatedBy) === 0)) {
      return res.status(400).json({
        error: 'Could not attribute event to your account. Log out and sign in again with your admin email and password, then try creating the event again.',
        code: 'CREATED_BY_UNKNOWN',
      });
    }

    const created = await eventModel.create({
      title: body.title,
      description: body.description,
      date: body.date,
      endDate: body.endDate ?? null,
      venue: body.venue,
      imageUrl: body.imageUrl,
      imageUrls: body.imageUrls,
      sponsors: body.sponsors,
      category: body.category,
      startTime: body.startTime,
      endTime: body.endTime ?? null,
      price: Number(body.price) || 0,
      currency: body.currency || 'NGN',
      isTrending: body.isTrending ?? false,
      location: body.location,
      eventType: body.eventType || 'in-person',
      streamUrl: body.streamUrl,
      streamProvider: body.streamProvider,
      ticketTypes: body.ticketTypes,
      createdBy: finalCreatedBy,
      isPublished: body.isPublished !== false,
    });
    await saveEventMerch(created.id, body.merch);

    const full = await eventModel.findById(created.id);
    const payload = full || created;
    return res.status(201).json({
      ...payload,
      id: String(payload.id),
      ticketTypes: payload.tickets || [],
    });
  } catch (err) {
    console.error('createEvent', err);
    return res.status(500).json({ error: err.message || 'Failed to create event' });
  }
}

/** PATCH /api/events/:id – owner can edit; super admin can edit any event. */
export async function updateEvent(req, res) {
  try {
    const isSuperAdmin = req.userRole === 'superadmin';
    const userId = req.userId;
    const body = req.body || {};
    const eventId = req.params.id;

    const eventRows = await query(
      'SELECT "id", "createdBy" FROM "Event" WHERE "id"::text = $1::text',
      [String(eventId)],
    );
    if (!eventRows.rows?.length) return res.status(404).json({ error: 'Event not found' });
    const event = eventRows.rows[0];
    const createdBy = event.createdBy;

    const ownsEvent = createdBy != null && String(createdBy) === String(userId);
    const superAdminOwnsNullEvent = isSuperAdmin && (createdBy == null || String(createdBy) === '0');
    if (!isSuperAdmin && !ownsEvent) {
      return res.status(403).json({ error: 'You can only edit events you created' });
    }
    if (isSuperAdmin && !ownsEvent && !superAdminOwnsNullEvent) {
      return res.status(403).json({ error: 'Super admin can only edit their own events, not another admin\'s' });
    }

    const previousEvent = await eventModel.findById(eventId);
    const previousMediaUrls = collectEventMediaUrls(previousEvent);

    const updated = await eventModel.update(eventId, {
      title: body.title,
      description: body.description,
      date: body.date,
      endDate: body.endDate,
      endTime: body.endTime,
      venue: body.venue,
      imageUrl: body.imageUrl,
      imageUrls: body.imageUrls,
      sponsors: body.sponsors,
      category: body.category,
      startTime: body.startTime,
      price: body.price != null ? Number(body.price) : undefined,
      location: body.location,
      eventType: body.eventType,
      streamUrl: body.streamUrl,
      streamProvider: body.streamProvider,
      isTrending: body.isTrending,
      ticketTypes: body.ticketTypes,
    });
    if (!updated) return res.status(404).json({ error: 'Event not found' });
    await saveEventMerch(eventId, body.merch);
    const full = (await eventModel.findById(eventId)) || updated;
    const nextMediaUrls = new Set(collectEventMediaUrls(full));
    const removedMediaUrls = previousMediaUrls.filter((url) => !nextMediaUrls.has(url));
    if (removedMediaUrls.length) {
      await deleteMediaUrlsFromCloudinary(removedMediaUrls);
    }

    return res.json({
      ...full,
      id: String(full.id ?? updated.id),
      ticketTypes: full.tickets || updated.tickets || [],
    });
    
  } catch (err) {
    console.error('updateEvent', err);
    return res.status(500).json({ error: err.message || 'Failed to update' });
  }
}

/** PATCH /api/events/:id/trending – Super admin can set any event (any owner). Other admins only their own. Body: { isTrending: boolean }. */
export async function setTrending(req, res) {
  try {
    const eventId = req.params.id;
    const isTrending = req.body && typeof req.body.isTrending === 'boolean' ? req.body.isTrending : true;
    const role = (req.userRole || req.user?.role || '').toLowerCase();
    const isSuperAdmin = role === 'superadmin' || req.userId === 0 || req.user?.id === 0 || String(req.userId) === '0' || String(req.user?.id) === '0';
    const userId = req.userId != null ? Number(req.userId) : null;

    if (!eventId) return res.status(400).json({ error: 'Event id required' });

    if (isSuperAdmin) {
      const result = await query(
        'UPDATE "Event" SET "isTrending" = $1, "updatedAt" = NOW() WHERE "id"::text = $2 RETURNING "id"',
        [isTrending, String(eventId)]
      ).catch((e) => {
        console.error('setTrending', e?.message || e);
        return { rows: [] };
      });
      if (!result.rows?.length) return res.status(404).json({ error: 'Event not found' });
      return res.json({ message: 'Updated', isTrending });
    }

    const result = await query(
      'UPDATE "Event" SET "isTrending" = $1, "updatedAt" = NOW() WHERE "id"::text = $2 AND "createdBy" = $3 RETURNING "id"',
      [isTrending, String(eventId), userId]
    ).catch((e) => {
      console.error('setTrending', e?.message || e);
      return { rows: [] };
    });
    if (!result.rows?.length) return res.status(404).json({ error: 'Event not found or you can only set trending for events you created' });
    return res.json({ message: 'Updated', isTrending });
  } catch (err) {
    console.error('setTrending', err);
    return res.status(500).json({ error: 'Failed to update trending status' });
  }
}

/** DELETE /api/events/:id - only owner or superadmin can delete */
export async function deleteEvent(req, res) {
  try {
    const deleted = await eventModel.delete(req.params.id, {
      isSuperAdmin: req.userRole === 'superadmin',
      userId: req.userId,
    });
    if (!deleted) return res.status(404).json({ error: 'Event not found' });
    const mediaUrls = collectEventMediaUrls(deleted);
    if (mediaUrls.length) {
      await deleteMediaUrlsFromCloudinary(mediaUrls);
    }
    return res.json({ message: 'Deleted' });
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ error: err.message });
    console.error('deleteEvent', err);
    return res.status(500).json({ error: 'Failed to delete event' });
  }
}
