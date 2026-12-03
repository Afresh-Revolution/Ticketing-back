import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMicrosite } from './micrositeRules.js';

test('microsite settings normalize slug, theme and FAQ content', () => {
  assert.deepEqual(normalizeMicrosite({
    slug: '  Summer-Show  ',
    themeColor: '#aBc123',
    faqs: [{ question: 'Where?', answer: 'At the venue.' }],
  }), {
    slug: 'summer-show',
    title: null,
    description: null,
    coverImage: null,
    themeColor: '#aBc123',
    faqs: [{ question: 'Where?', answer: 'At the venue.' }],
  });
});

test('microsite settings reject unsafe slugs, URLs, colors and unbounded FAQ content', () => {
  assert.equal(normalizeMicrosite({ slug: '../admin' }), null);
  assert.equal(normalizeMicrosite({ slug: 'valid', coverImage: 'javascript:alert(1)' }), null);
  assert.equal(normalizeMicrosite({ slug: 'valid', themeColor: 'red' }), null);
  assert.equal(normalizeMicrosite({ slug: 'valid', faqs: Array(11).fill({ question: 'Q', answer: 'A' }) }), null);
});
