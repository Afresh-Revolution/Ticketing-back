import assert from 'node:assert/strict';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { publicMicrositeBySlug } from '../src/modules/gatewav2/discover.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await query(
      `SELECT e.id FROM "Event" e
       WHERE e."isPublished" = TRUE
         AND COALESCE(to_jsonb(e)->>'visibility', 'public') NOT IN ('private', 'invite_only', 'circle')
       LIMIT 1`,
    )).rows[0];
    assert.ok(event, 'integration requires a published event');
    await query(
      `UPDATE "Event" SET date = CURRENT_DATE + 30, "endDate" = NULL, "startTime" = '18:00',
       "endTime" = '23:00', timezone = 'Africa/Lagos', "isPublished" = TRUE,
       "listingStatus" = 'published', "isRecurring" = FALSE WHERE id = $1`,
      [event.id],
    );
    const slug = `microsite-test-${Date.now()}`;
    await query(
      `INSERT INTO "EventMicrosite" ("eventId", slug, title, description, "themeColor", faqs)
       VALUES ($1, $2, 'Test microsite', 'Public event landing page', '#123456', $3::jsonb)`,
      [String(event.id), slug, JSON.stringify([{ question: 'Where?', answer: 'At the venue.' }])],
    );
    const page = await publicMicrositeBySlug(slug);
    assert.equal(page?.event.id, String(event.id));
    assert.equal(page?.microsite.title, 'Test microsite');
    assert.equal(page?.microsite.faqs[0].answer, 'At the venue.');

    await query(`UPDATE "Event" SET "isPublished" = FALSE WHERE id = $1`, [event.id]);
    assert.equal(await publicMicrositeBySlug(slug), null, 'unpublished events must not expose microsite data');
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Microsite visibility integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
