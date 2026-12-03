import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRecommendations } from './recommendationRules.js';

test('recommendation scores explain explicit follows and saved-event similarity', () => {
  const ranked = rankRecommendations([
    { id: 'followed', organizer: 'North Hall', category: 'Music', venue: 'Civic Arena', date: new Date(Date.now() + 2 * 86400000).toISOString() },
    { id: 'other', organizer: 'New Organizer', category: 'Food', venue: 'Other Hall', date: new Date(Date.now() + 40 * 86400000).toISOString() },
    { id: 'already-saved', organizer: 'North Hall', category: 'Music', venue: 'Civic Arena', date: new Date().toISOString() },
  ], {
    organizerFollows: [{ organizerName: 'North Hall' }],
    socialFollows: [{ entityType: 'category', entityName: 'Music' }, { entityType: 'venue', entityName: 'Civic Arena' }],
    savedEvents: [{ id: 'already-saved', category: 'Music', cityName: 'Jos' }],
  });
  assert.equal(ranked[0].event.id, 'followed');
  assert.deepEqual(ranked[0].reasons, [
    'Organizer you follow',
    'Category you follow',
    'Venue you follow',
    'Similar to an event you saved',
    'Starting soon',
  ]);
  assert.equal(ranked.some((item) => item.event.id === 'already-saved'), false);
});

test('sold-out events rank below otherwise equal available events', () => {
  const ranked = rankRecommendations([
    { id: 'sold', date: '2030-01-01T00:00:00.000Z', availability: 'sold_out' },
    { id: 'open', date: '2030-01-01T00:00:00.000Z', availability: 'available' },
    { id: 'cancelled', date: '2030-01-01T00:00:00.000Z', availability: 'cancelled' },
  ]);
  assert.equal(ranked[0].event.id, 'open');
  assert.equal(ranked[1].score, -2);
  assert.equal(ranked.some((item) => item.event.id === 'cancelled'), false);
});

test('offline preference fixtures place a relevant public event in each top three without using coordinates', () => {
  const candidates = [
    { id: 'music-hall', organizer: 'North Hall', category: 'Music', venue: 'Civic Arena', date: '2030-01-01T00:00:00.000Z' },
    { id: 'art-market', organizer: 'Market Group', category: 'Art', venue: 'Old Market', date: '2030-02-01T00:00:00.000Z' },
    { id: 'food-night', organizer: 'Food Club', category: 'Food', venue: 'Civic Arena', date: '2030-03-01T00:00:00.000Z' },
    { id: 'new-comedy', organizer: 'New Organizer', category: 'Comedy', venue: 'Studio', date: '2030-04-01T00:00:00.000Z' },
  ];
  const cohort = [
    {
      preferences: { organizerFollows: [{ organizerName: 'North Hall' }] },
      relevantIds: new Set(['music-hall']),
    },
    {
      preferences: { socialFollows: [{ entityType: 'venue', entityName: 'Civic Arena' }] },
      relevantIds: new Set(['music-hall', 'food-night']),
    },
    {
      preferences: { savedEvents: [{ id: 'saved', category: 'Art', cityName: 'Jos' }] },
      relevantIds: new Set(['art-market']),
    },
  ];
  const hitAtThree = cohort.filter(({ preferences, relevantIds }) =>
    rankRecommendations(candidates, preferences).slice(0, 3).some(({ event }) => relevantIds.has(event.id)),
  ).length / cohort.length;
  assert.equal(hitAtThree, 1);
  const withCoordinates = candidates.map((event) => ({ ...event, latitude: 9.9, longitude: 8.9 }));
  const baseline = rankRecommendations(candidates, cohort[0].preferences).map(({ event, score }) => [event.id, score]);
  const located = rankRecommendations(withCoordinates, cohort[0].preferences).map(({ event, score }) => [event.id, score]);
  assert.deepEqual(located, baseline);
});
