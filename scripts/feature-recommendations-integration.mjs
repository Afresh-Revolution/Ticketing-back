import assert from 'node:assert/strict';
import { query, disconnectDb } from '../src/shared/config/db.js';
import { suggestionsFor } from '../src/modules/gatewav2/community.js';

try {
  const user = (await query(`SELECT id FROM "User" WHERE id ~ '^[0-9]+$' AND id::integer > 0 LIMIT 1`)).rows[0];
  assert.ok(user, 'integration requires a user account');
  const result = await suggestionsFor({ userId: Number(user.id), query: { city: 'Jos' } });
  assert.equal(result.ranking, 'transparent-rules-v1');
  assert.equal(result.appliedFilters.city, 'Jos');
  assert.ok(Array.isArray(result.ranked));
  assert.ok(result.ranked.every((item) => Array.isArray(item.reasons) && Number.isFinite(item.score)));
  console.log('Recommendation integration passed; query was read-only');
} finally {
  await disconnectDb();
}
