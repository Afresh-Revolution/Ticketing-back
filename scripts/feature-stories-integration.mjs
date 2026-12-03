import assert from 'node:assert/strict';
import { query, transaction, disconnectDb, createId } from '../src/shared/config/db.js';
import { listEventStories, listMedia } from '../src/modules/gatewav2/organizer.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await query('SELECT id FROM "Event" LIMIT 1')).rows[0];
    assert.ok(event, 'integration requires an existing event');
    await query(
      `UPDATE "Event" SET "isPublished" = TRUE, "listingStatus" = 'published' WHERE id = $1`,
      [event.id],
    );
    const activeStoryId = createId();
    const expiredStoryId = createId();
    const photoId = createId();
    await query(
      `INSERT INTO "MediaAsset" (id, "eventId", url, caption, status, "mediaKind", "expiresAt")
       VALUES
         ($1, $4, 'https://example.test/active.jpg', 'Active story', 'approved', 'story', NOW() + INTERVAL '1 hour'),
         ($2, $4, 'https://example.test/expired.jpg', 'Expired story', 'approved', 'story', NOW() - INTERVAL '1 hour'),
         ($3, $4, 'https://example.test/photo.jpg', 'Regular photo', 'approved', 'photo', NULL)`,
      [activeStoryId, expiredStoryId, photoId, String(event.id)],
    );
    const stories = await listEventStories(String(event.id));
    assert.deepEqual(stories.map((story) => story.id), [activeStoryId]);
    const photos = await listMedia(String(event.id));
    assert.deepEqual(photos.map((photo) => photo.id), [photoId]);
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Story visibility integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
