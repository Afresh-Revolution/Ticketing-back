import assert from 'node:assert/strict';
import { transaction, disconnectDb } from '../src/shared/config/db.js';
import { searchEvents } from '../src/modules/gatewav2/discover.js';
import {
  bookmarkAgendaSession,
  createAgendaSession,
  listAgenda,
  removeAgendaBookmark,
  updateAgendaSession,
} from '../src/modules/gatewav2/agenda.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await searchEvents({ page: 1, pageSize: 5 })).events[0];
    assert.ok(event, 'integration requires a public event');
    const manager = { userId: 0, userRole: 'superadmin' };
    const attendee = { userId: 987654321 };
    const startsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const created = await createAgendaSession(manager, String(event.id), {
      title: 'Integration keynote',
      description: 'Temporary agenda fixture',
      sessionType: 'talk',
      stage: 'Main stage',
      speaker: 'Test speaker',
      startsAt,
      endsAt,
      timezone: 'Africa/Lagos',
    });
    const sessionId = created.session.id;
    await bookmarkAgendaSession(attendee, sessionId);
    await bookmarkAgendaSession(attendee, sessionId);
    let agenda = await listAgenda(attendee, String(event.id));
    assert.equal(agenda.sessions.find((session) => session.id === sessionId)?.bookmarked, true);

    await removeAgendaBookmark(attendee, sessionId);
    agenda = await listAgenda(attendee, String(event.id));
    assert.equal(agenda.sessions.find((session) => session.id === sessionId)?.bookmarked, false);

    const moved = new Date(Date.parse(startsAt) + 60 * 60 * 1000).toISOString();
    const movedEnd = new Date(Date.parse(endsAt) + 60 * 60 * 1000).toISOString();
    await updateAgendaSession(manager, String(event.id), sessionId, {
      startsAt: moved,
      endsAt: movedEnd,
    });
    const cancelled = await updateAgendaSession(manager, String(event.id), sessionId, { status: 'cancelled' });
    assert.equal(cancelled.session.status, 'cancelled');
    agenda = await listAgenda(attendee, String(event.id));
    assert.equal(agenda.sessions.some((session) => session.id === sessionId), false);

    await assert.rejects(
      createAgendaSession(manager, String(event.id), {
        title: 'Invalid time',
        startsAt,
        endsAt: startsAt,
      }),
      (error) => error.statusCode === 400,
    );
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Event agenda integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
