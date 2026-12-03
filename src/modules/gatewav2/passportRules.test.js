import test from 'node:test';
import assert from 'node:assert/strict';
import { passportAchievements } from './passportRules.js';

test('passport achievements use distinct verified event stamps and normalized categories/cities', () => {
  const result = passportAchievements([
    { eventId: '1', category: 'Music', city: 'Jos' },
    { eventId: '1', category: 'Music', city: 'Jos' },
    { eventId: '2', category: 'Food festival', city: 'Abuja' },
    { eventId: '3', category: 'Technology conference', city: 'Lagos' },
  ]);
  assert.deepEqual(result.stats, { attendedEvents: 3, citiesVisited: 3, categoriesExplored: 3 });
  assert.equal(result.achievements.find((item) => item.id === 'first_wave').earned, true);
  assert.equal(result.achievements.find((item) => item.id === 'music_lover').earned, true);
  assert.equal(result.achievements.find((item) => item.id === 'food_explorer').earned, true);
  assert.equal(result.achievements.find((item) => item.id === 'conference_enthusiast').earned, true);
  assert.equal(result.achievements.find((item) => item.id === 'city_explorer').earned, true);
  assert.equal(result.achievements.find((item) => item.id === 'social_explorer').earned, true);
});

test('passport achievements do not award from missing or duplicate event identity', () => {
  const result = passportAchievements([
    { eventId: '', category: 'Music', city: 'Jos' },
    { eventId: '1', category: 'Music', city: 'Jos' },
    { eventId: '1', category: 'Food', city: 'Abuja' },
  ]);
  assert.deepEqual(result.stats, { attendedEvents: 1, citiesVisited: 1, categoriesExplored: 1 });
  assert.equal(result.achievements.find((item) => item.id === 'food_explorer').earned, false);
  assert.equal(result.achievements.find((item) => item.id === 'city_explorer').earned, false);
});
