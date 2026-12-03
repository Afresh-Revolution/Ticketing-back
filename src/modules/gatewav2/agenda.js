import { createId, query } from '../../shared/config/db.js';
import { assertManager, audit, httpError, userIdOf } from './access.js';
import { publicEventDetail } from './discover.js';

const SESSION_TYPES = new Set(['talk', 'workshop', 'performance', 'break', 'competition', 'other']);

function boundedText(value, label, max, required = false) {
  const text = String(value ?? '').trim();
  if ((required && !text) || text.length > max) {
    throw httpError(400, `${label} must be ${required ? 'present and ' : ''}at most ${max} characters`);
  }
  return text;
}

function validDate(value, label) {
  const isoTimestamp = typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
  if (!(isoTimestamp || value instanceof Date) || !Number.isFinite(Date.parse(value))) {
    throw httpError(400, `${label} must be a valid ISO timestamp`);
  }
  return new Date(value).toISOString();
}

function validTimezone(value) {
  const timezone = boundedText(value || 'Africa/Lagos', 'Timezone', 80, true);
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw httpError(400, 'Timezone must be a valid IANA timezone');
  }
  return timezone;
}

function normalizeSession(input, fallback = {}) {
  const title = boundedText(input.title ?? fallback.title, 'Title', 160, true);
  const description = boundedText(input.description ?? fallback.description, 'Description', 5000);
  const sessionType = String(input.sessionType ?? fallback.sessionType ?? 'other');
  if (!SESSION_TYPES.has(sessionType)) throw httpError(400, 'Choose a supported agenda session type');
  const startsAt = validDate(input.startsAt ?? fallback.startsAt, 'Start time');
  const endsAt = validDate(input.endsAt ?? fallback.endsAt, 'End time');
  if (Date.parse(endsAt) <= Date.parse(startsAt)) throw httpError(400, 'End time must be after start time');
  const status = String(input.status ?? fallback.status ?? 'scheduled');
  if (!['scheduled', 'cancelled'].includes(status)) throw httpError(400, 'Choose scheduled or cancelled status');
  return {
    title,
    description,
    sessionType,
    stage: boundedText(input.stage ?? fallback.stage, 'Stage', 120),
    speaker: boundedText(input.speaker ?? fallback.speaker, 'Speaker or performer', 160),
    startsAt,
    endsAt,
    timezone: validTimezone(input.timezone ?? fallback.timezone),
    status,
  };
}

export async function listAgenda(req, eventId) {
  const event = await publicEventDetail(eventId);
  const timezone = event?.timezone || (await assertManager(req, eventId)).event.timezone || 'Africa/Lagos';
  const result = await query(
    `SELECT s.id, s."eventId", s.title, s.description, s."sessionType", s.stage, s.speaker,
       s."startsAt", s."endsAt", s.timezone, s.status,
       (b."sessionId" IS NOT NULL) AS "bookmarked"
     FROM "EventAgendaSession" s
     LEFT JOIN "EventAgendaBookmark" b
       ON b."sessionId" = s.id AND b."userId" = $2
     WHERE s."eventId" = $1 AND s.status = 'scheduled'
     ORDER BY s."startsAt", s.stage, s.id`,
    [String(eventId), userIdOf(req) ?? -1],
  );
  return { eventId: String(eventId), timezone, sessions: result.rows || [] };
}

export async function createAgendaSession(req, eventId, body = {}) {
  const { event } = await assertManager(req, eventId);
  const session = normalizeSession(body, { timezone: event.timezone || 'Africa/Lagos' });
  const result = await query(
    `INSERT INTO "EventAgendaSession"
       (id, "eventId", title, description, "sessionType", stage, speaker, "startsAt", "endsAt", timezone, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING id, "eventId", title, description, "sessionType", stage, speaker, "startsAt", "endsAt", timezone, status`,
    [createId(), String(eventId), session.title, session.description, session.sessionType,
      session.stage, session.speaker, session.startsAt, session.endsAt, session.timezone, session.status],
  );
  await audit(userIdOf(req), 'agenda_session_created', 'agenda_session', result.rows[0].id, {
    eventId: String(eventId),
    sessionType: session.sessionType,
    stage: session.stage,
  });
  return { session: result.rows[0] };
}

export async function updateAgendaSession(req, eventId, sessionId, body = {}) {
  await assertManager(req, eventId);
  const current = (await query(
    `SELECT * FROM "EventAgendaSession" WHERE id = $1 AND "eventId" = $2 LIMIT 1`,
    [String(sessionId), String(eventId)],
  )).rows[0];
  if (!current) throw httpError(404, 'Agenda session not found');
  const session = normalizeSession(body, current);
  const updated = await query(
    `UPDATE "EventAgendaSession"
     SET title=$3, description=$4, "sessionType"=$5, stage=$6, speaker=$7,
         "startsAt"=$8, "endsAt"=$9, timezone=$10, status=$11, "updatedAt"=NOW()
     WHERE id=$1 AND "eventId"=$2
     RETURNING id, "eventId", title, description, "sessionType", stage, speaker, "startsAt", "endsAt", timezone, status`,
    [String(sessionId), String(eventId), session.title, session.description, session.sessionType,
      session.stage, session.speaker, session.startsAt, session.endsAt, session.timezone, session.status],
  );
  await audit(userIdOf(req), 'agenda_session_updated', 'agenda_session', sessionId, {
    eventId: String(eventId),
    status: session.status,
  });
  return { session: updated.rows[0] };
}

export async function bookmarkAgendaSession(req, sessionId) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to save an agenda session');
  const session = (await query(
    `SELECT s.id, s."eventId" FROM "EventAgendaSession" s
     WHERE s.id = $1 AND s.status = 'scheduled' LIMIT 1`,
    [String(sessionId)],
  )).rows[0];
  if (!session || !(await publicEventDetail(session.eventId))) throw httpError(404, 'Agenda session not found');
  await query(
    `INSERT INTO "EventAgendaBookmark" ("sessionId", "userId")
     VALUES ($1, $2) ON CONFLICT ("sessionId", "userId") DO NOTHING`,
    [String(sessionId), userId],
  );
  return { bookmarked: true };
}

export async function removeAgendaBookmark(req, sessionId) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to manage saved agenda sessions');
  await query(
    `DELETE FROM "EventAgendaBookmark" WHERE "sessionId" = $1 AND "userId" = $2`,
    [String(sessionId), userId],
  );
  return { bookmarked: false };
}
