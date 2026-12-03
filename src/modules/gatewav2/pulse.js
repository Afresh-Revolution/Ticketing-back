import { query, transaction, createId } from '../../shared/config/db.js';
import { audit, eventRole, httpError, userIdOf } from './access.js';

const publicEvent = async (req, eventId) => {
  const access = await eventRole(req, eventId);
  const { event, role } = access;
  const canManage = ['superadmin', 'owner', 'manager'].includes(role);
  if (!canManage && (event.isPublished !== true || ['draft', 'unpublished'].includes(event.listingStatus) ||
      ['private', 'invite_only', 'circle'].includes(event.visibility))) {
    throw httpError(404, 'Event not found');
  }
  return { event, canManage };
};

const requireUser = (req) => {
  const id = userIdOf(req);
  if (id == null) throw httpError(401, 'Sign in to continue.');
  return String(id);
};

export async function getPulse(req, eventId) {
  const { event, canManage } = await publicEvent(req, eventId);
  const [announcements, questions, pollRows] = await Promise.all([
    query(`SELECT id,title,body,kind,created_at AS "createdAt"
           FROM event_pulse_announcements
           WHERE event_id=$1 AND status='published' AND (expires_at IS NULL OR expires_at>now())
           ORDER BY created_at DESC LIMIT 20`, [String(event.id)]),
    query(`SELECT q.id,q.body,q.status,q.created_at AS "createdAt",count(v.user_id)::int AS votes,
                  COALESCE(bool_or(v.user_id=$2),false) AS "hasVoted"
           FROM event_pulse_questions q
           LEFT JOIN event_pulse_question_votes v ON v.question_id=q.id
           WHERE q.event_id=$1 AND (q.status='approved' OR ($3::boolean AND q.status='pending'))
           GROUP BY q.id
           ORDER BY (q.status='pending') DESC,votes DESC,q.created_at DESC LIMIT 50`,
      [String(event.id), userIdOf(req) == null ? null : String(userIdOf(req)), canManage]),
    query(`SELECT p.id,p.question,
                  CASE WHEN p.status='open' AND p.closes_at<=now() THEN 'closed' ELSE p.status END AS status,
                  p.closes_at AS "closesAt",p.created_at AS "createdAt",
                  o.id AS "optionId",o.label,o.position,count(v.user_id)::int AS votes,
                  COALESCE(bool_or(v.user_id=$2),false) AS "hasVoted"
           FROM event_pulse_polls p
           JOIN event_pulse_poll_options o ON o.poll_id=p.id
           LEFT JOIN event_pulse_poll_votes v ON v.poll_id=p.id AND v.option_id=o.id
           WHERE p.event_id=$1 AND (p.status='open' OR $3::boolean)
           GROUP BY p.id,o.id
           ORDER BY p.created_at DESC,o.position`,
      [String(event.id), userIdOf(req) == null ? null : String(userIdOf(req)), canManage]),
  ]);
  const polls = new Map();
  for (const row of pollRows.rows) {
    let poll = polls.get(row.id);
    if (!poll) {
      poll = { id: row.id, question: row.question, status: row.status, closesAt: row.closesAt, createdAt: row.createdAt, options: [] };
      polls.set(row.id, poll);
    }
    poll.options.push({ id: row.optionId, label: row.label, votes: row.votes, hasVoted: row.hasVoted });
  }
  return {
    event: { id: String(event.id), title: String(event.title || ''), isLive: Boolean(event.isLive) },
    canManage,
    announcements: announcements.rows,
    questions: questions.rows,
    polls: Array.from(polls.values()),
  };
}

export async function createPulseAnnouncement(req, eventId, body) {
  const { event, canManage } = await publicEvent(req, eventId);
  if (!canManage) throw httpError(403, 'Only event organizers can publish announcements.');
  const userId = requireUser(req);
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  const kind = body.kind === 'logistics' ? 'logistics' : body.kind === 'update' ? 'update' : null;
  if (!title || title.length > 160 || !text || text.length > 2000 || !kind) {
    throw httpError(400, 'Enter a title, message and valid announcement type.');
  }
  let expiresAt = null;
  if (body.expiresAt != null && body.expiresAt !== '') {
    const parsed = new Date(body.expiresAt);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw httpError(400, 'Choose a future announcement expiry.');
    }
    expiresAt = parsed.toISOString();
  }
  const id = createId();
  await query(`INSERT INTO event_pulse_announcements(id,event_id,created_by,title,body,kind,expires_at)
               VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [id, String(event.id), userId, title, text, kind, expiresAt]);
  await audit(userId, 'pulse_announcement_created', 'event', event.id, { announcementId: id, kind });
  return { id, title, body: text, kind, createdAt: new Date().toISOString() };
}

export async function archivePulseAnnouncement(req, eventId, announcementId) {
  const { event, canManage } = await publicEvent(req, eventId);
  if (!canManage) throw httpError(403, 'Only event organizers can archive announcements.');
  const updated = await query(`UPDATE event_pulse_announcements SET status='archived'
                               WHERE id=$1 AND event_id=$2 AND status='published' RETURNING id`,
    [announcementId, String(event.id)]);
  if (!updated.rows.length) throw httpError(404, 'Announcement not found.');
  await audit(requireUser(req), 'pulse_announcement_archived', 'event', event.id, { announcementId });
  return { archived: true };
}

export async function submitPulseQuestion(req, eventId, body) {
  const { event } = await publicEvent(req, eventId);
  const userId = requireUser(req);
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  if (text.length < 5 || text.length > 500) throw httpError(400, 'Questions must be 5–500 characters.');
  const id = createId();
  await query(`INSERT INTO event_pulse_questions(id,event_id,user_id,body) VALUES($1,$2,$3,$4)`,
    [id, String(event.id), userId, text]);
  return { id, status: 'pending', message: 'Your question was sent to event moderators for review.' };
}

export async function moderatePulseQuestion(req, eventId, questionId, status) {
  const { event, canManage } = await publicEvent(req, eventId);
  if (!canManage) throw httpError(403, 'Only event organizers can moderate questions.');
  const userId = requireUser(req);
  if (!['approved', 'rejected'].includes(status)) throw httpError(400, 'Choose approve or reject.');
  const updated = await query(`UPDATE event_pulse_questions SET status=$3,moderated_by=$4,moderated_at=now()
                               WHERE id=$1 AND event_id=$2 AND status='pending' RETURNING id`,
    [questionId, String(event.id), status, userId]);
  if (!updated.rows.length) throw httpError(409, 'Question is missing or has already been moderated.');
  await audit(userId, `pulse_question_${status}`, 'event', event.id, { questionId });
  return { id: questionId, status };
}

export async function votePulseQuestion(req, eventId, questionId, on) {
  const { event } = await publicEvent(req, eventId);
  const userId = requireUser(req);
  return transaction(async () => {
    const question = await query(`SELECT id FROM event_pulse_questions
                                  WHERE id=$1 AND event_id=$2 AND status='approved' FOR UPDATE`,
      [questionId, String(event.id)]);
    if (!question.rows.length) throw httpError(404, 'Question not found.');
    if (on) {
      await query(`INSERT INTO event_pulse_question_votes(question_id,user_id) VALUES($1,$2)
                   ON CONFLICT(question_id,user_id) DO NOTHING`, [questionId, userId]);
    } else {
      await query(`DELETE FROM event_pulse_question_votes WHERE question_id=$1 AND user_id=$2`, [questionId, userId]);
    }
    return { voted: on };
  });
}

export async function createPulsePoll(req, eventId, body) {
  const { event, canManage } = await publicEvent(req, eventId);
  if (!canManage) throw httpError(403, 'Only event organizers can create polls.');
  const userId = requireUser(req);
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const options = Array.isArray(body.options) ? body.options.map((value) => typeof value === 'string' ? value.trim() : '') : [];
  if (question.length < 5 || question.length > 240 || options.length < 2 || options.length > 8 ||
      options.some((option) => !option || option.length > 160) ||
      new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
    throw httpError(400, 'Polls need a 5–240 character question and 2–8 distinct options.');
  }
  let closesAt = null;
  if (body.closesAt != null && body.closesAt !== '') {
    const parsed = new Date(body.closesAt);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw httpError(400, 'Choose a future poll deadline.');
    }
    closesAt = parsed.toISOString();
  }
  const id = createId();
  await transaction(async () => {
    await query(`INSERT INTO event_pulse_polls(id,event_id,created_by,question,closes_at)
                 VALUES($1,$2,$3,$4,$5)`, [id, String(event.id), userId, question, closesAt]);
    for (const [position, label] of options.entries()) {
      await query(`INSERT INTO event_pulse_poll_options(id,poll_id,label,position) VALUES($1,$2,$3,$4)`,
        [createId(), id, label, position]);
    }
    await audit(userId, 'pulse_poll_created', 'event', event.id, { pollId: id, optionCount: options.length });
  });
  return { id, question, status: 'open', closesAt, options: options.map((label) => ({ label, votes: 0 })) };
}

export async function castPulsePollVote(req, eventId, pollId, optionId) {
  const { event } = await publicEvent(req, eventId);
  const userId = requireUser(req);
  return transaction(async () => {
    const poll = await query(`SELECT id,status,closes_at FROM event_pulse_polls
                              WHERE id=$1 AND event_id=$2 FOR UPDATE`, [pollId, String(event.id)]);
    const row = poll.rows[0];
    if (!row) throw httpError(404, 'Poll not found.');
    if (row.status !== 'open' || (row.closes_at && new Date(row.closes_at).getTime() <= Date.now())) {
      throw httpError(409, 'This poll is closed.');
    }
    const option = await query(`SELECT id FROM event_pulse_poll_options WHERE id=$1 AND poll_id=$2`,
      [optionId, pollId]);
    if (!option.rows.length) throw httpError(400, 'Choose an option from this poll.');
    await query(`INSERT INTO event_pulse_poll_votes(poll_id,option_id,user_id) VALUES($1,$2,$3)
                 ON CONFLICT(poll_id,user_id) DO UPDATE SET option_id=EXCLUDED.option_id,created_at=now()`,
      [pollId, optionId, userId]);
    return { pollId, optionId };
  });
}

export async function closePulsePoll(req, eventId, pollId) {
  const { event, canManage } = await publicEvent(req, eventId);
  if (!canManage) throw httpError(403, 'Only event organizers can close polls.');
  const updated = await query(`UPDATE event_pulse_polls SET status='closed'
                               WHERE id=$1 AND event_id=$2 AND status='open' RETURNING id`,
    [pollId, String(event.id)]);
  if (!updated.rows.length) throw httpError(404, 'Open poll not found.');
  await audit(requireUser(req), 'pulse_poll_closed', 'event', event.id, { pollId });
  return { id: pollId, status: 'closed' };
}
