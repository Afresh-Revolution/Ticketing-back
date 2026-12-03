import assert from 'node:assert/strict';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { followSocialEntity, listSocialFollows } from '../src/modules/gatewav2/community.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const user = (await query(`SELECT id FROM "User" WHERE id ~ '^[1-9][0-9]{0,8}$' LIMIT 1`)).rows[0];
    assert.ok(user, 'integration requires an existing test user');
    const req = { userId: user.id };
    const name = `Social follow integration ${Date.now()}`;
    await followSocialEntity(req, { entityType: 'venue', entityName: name }, true);
    await followSocialEntity(req, { entityType: 'venue', entityName: ` ${name.toUpperCase()} ` }, true);
    let follows = await listSocialFollows(req);
    const venueFollows = follows.filter((follow) => follow.entityType === 'venue' && follow.entityKey === name.toLowerCase());
    assert.equal(venueFollows.length, 1, 'repeated follows must be idempotent');
    assert.equal(venueFollows[0].entityName, name.toUpperCase(), 'display name may be refreshed without duplicating identity');

    await followSocialEntity(req, { entityType: 'category', entityName: name }, true);
    follows = await listSocialFollows(req);
    assert.ok(follows.some((follow) => follow.entityType === 'category' && follow.entityKey === name.toLowerCase()));

    await followSocialEntity(req, { entityType: 'venue', entityName: name }, false);
    follows = await listSocialFollows(req);
    assert.ok(!follows.some((follow) => follow.entityType === 'venue' && follow.entityKey === name.toLowerCase()));
    assert.ok(follows.some((follow) => follow.entityType === 'category' && follow.entityKey === name.toLowerCase()));
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Social follow integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
