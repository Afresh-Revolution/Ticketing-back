import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewEligibility } from './reviewRules.js';

const start = Date.parse('2026-11-26T10:00:00+01:00');
const event = { date: '2026-11-26T10:00:00+01:00' };
const reservations = [{ type: 'reservation' }];
const denied = (fn, code = 403) => assert.throws(fn, (error) => error.statusCode === code);

test('reservation reviews open exactly at the start and remain open afterward', () => {
  denied(() => reviewEligibility(event, reservations, false, start - 1));
  reviewEligibility(event, reservations, false, start);
  reviewEligibility(event, reservations, false, start + 86400000 * 30);
});

test('even admitted users cannot review reservation events before the start', () => {
  denied(() => reviewEligibility(event, reservations, true, start - 1));
});

test('paid, free, mixed and empty ticket pools still require attendance', () => {
  for (const tickets of [[{ type: 'paid' }], [{ type: 'free' }], [...reservations, { type: 'paid' }], [], [{}]]) {
    denied(() => reviewEligibility(event, tickets, false, start));
    reviewEligibility(event, tickets, true, start);
  }
});

test('missing events and unknown reservation start times fail closed', () => {
  denied(() => reviewEligibility(null, reservations, false, start), 404);
  for (const date of [null, '', 'invalid']) {
    denied(() => reviewEligibility({ date }, reservations, false, start));
  }
});

test('reservation ticket types tolerate casing and whitespace', () => {
  reviewEligibility(event, [{ type: ' Reservation ' }], false, start);
});
