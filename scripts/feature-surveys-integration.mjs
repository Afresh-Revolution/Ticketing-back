import assert from 'node:assert/strict';
import { createId, query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { searchEvents } from '../src/modules/gatewav2/discover.js';
import {
  createSurvey,
  listPublishedSurveys,
  submitSurvey,
  surveyReport,
  updateSurvey,
} from '../src/modules/gatewav2/surveys.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await searchEvents({ page: 1, pageSize: 5 })).events[0];
    const attendee = (await query(
      `SELECT id, name FROM "User" WHERE id ~ '^[0-9]+$' AND id::integer > 0 AND name IS NOT NULL LIMIT 1`,
    )).rows[0];
    assert.ok(event && attendee, 'integration requires a public event and a named user');
    const manager = { userId: 0, userRole: 'superadmin' };
    const user = { userId: Number(attendee.id) };
    const created = await createSurvey(manager, String(event.id), {
      title: 'Post-event feedback',
      status: 'published',
      questions: [
        { id: 'rating', prompt: 'How was the event?', type: 'rating' },
        { id: 'venue', prompt: 'Choose a venue quality', type: 'choice', options: ['Excellent', 'Good', 'Needs work'] },
        { id: 'comment', prompt: 'Any other feedback?', type: 'text' },
      ],
    });
    const surveyId = created.survey.id;
    await assert.rejects(
      submitSurvey(user, String(event.id), surveyId, {
        answers: { rating: 5, venue: 'Excellent', comment: 'No attendance record yet.' },
      }),
      (error) => error.statusCode === 403,
    );
    await query(
      `INSERT INTO "AttendanceStamp" (id, "userId", "eventId", "orderId", source)
       VALUES ($1,$2,$3,$4,'checkin')`,
      [createId(), user.userId, String(event.id), `survey-test-${user.userId}`],
    );
    const answers = { rating: 5, venue: 'Excellent', comment: 'Wonderful production.' };
    assert.equal((await submitSurvey(user, String(event.id), surveyId, { answers })).replayed, false);
    assert.equal((await submitSurvey(user, String(event.id), surveyId, { answers })).replayed, true);
    const report = await surveyReport(manager, String(event.id), surveyId);
    assert.equal(report.responseCount, 1);
    assert.equal(report.questions.find((item) => item.id === 'rating')?.average, 5);
    assert.equal(report.questions.find((item) => item.id === 'venue')?.counts.Excellent, 1);
    assert.equal('responses' in report.questions.find((item) => item.id === 'comment'), false);
    await assert.rejects(
      updateSurvey(manager, String(event.id), surveyId, {
        questions: [{ id: 'changed', prompt: 'Changed question', type: 'text' }],
      }),
      (error) => error.statusCode === 409,
    );
    await updateSurvey(manager, String(event.id), surveyId, { status: 'closed' });
    assert.equal((await listPublishedSurveys(user, String(event.id))).surveys.some((item) => item.id === surveyId), false);
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Event survey integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
