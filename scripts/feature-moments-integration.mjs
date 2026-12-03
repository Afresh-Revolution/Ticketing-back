import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import router from '../src/modules/gatewav2/routes.js';

const rollback = new Error('ROLLBACK_TEST');
async function invoke(path, method, req) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `Route not found: ${method} ${path}`);
  let finish;
  const completed = new Promise((resolve) => { finish = resolve; });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; finish(); return this; },
  };
  await route.stack.at(-1).handle(req, res, (error) => { throw error; });
  let timer;
  await Promise.race([
    completed,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Moments route timed out: ${method} ${path}`)), 10000);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  return res;
}

try {
  await transaction(async () => {
    const planId = randomUUID();
    await query(`INSERT INTO "Plan" (id, "ownerUserId", name) VALUES ($1,1,'Guestbook integration')`, [planId]);
    for (const userId of [2, 3]) {
      await query(
        `INSERT INTO "PlanMember" (id,"planId","userId",role,rsvp) VALUES ($1,$2,$3,'member','going')`,
        [randomUUID(), planId, userId],
      );
    }
    const submitted = await invoke('/plans/:id/guestbook', 'post', {
      userId: 2, params: { id: planId }, body: { body: 'Thank you for a wonderful gathering.' },
    });
    assert.equal(submitted.statusCode, 201);
    const ownEntry = submitted.body.guestbook.find((entry) => entry.userId === 2);
    assert.equal(ownEntry.status, 'pending');
    assert.equal(submitted.body.guestbook.length, 1);
    const otherMember = await invoke('/plans/:id', 'get', { userId: 3, params: { id: planId } });
    assert.equal(otherMember.body.guestbook.length, 0);
    const unauthorized = await invoke('/plans/:id/guestbook/:entryId/moderation', 'post', {
      userId: 3, params: { id: planId, entryId: ownEntry.id }, body: { status: 'approved' },
    });
    assert.equal(unauthorized.statusCode, 403);
    const approved = await invoke('/plans/:id/guestbook/:entryId/moderation', 'post', {
      userId: 1, params: { id: planId, entryId: ownEntry.id }, body: { status: 'approved' },
    });
    assert.equal(approved.body.guestbook[0].status, 'approved');
    const removed = await invoke('/plans/:id/guestbook/:entryId', 'delete', {
      userId: 2, params: { id: planId, entryId: ownEntry.id },
    });
    assert.equal(removed.body.guestbook.length, 0);
    console.log('PASS: guestbook submission, private pending visibility, manager moderation and author deletion.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Moments guestbook fixtures rolled back.');
} finally {
  await disconnectDb();
}
