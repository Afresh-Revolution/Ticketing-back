import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonLdScript, renderCountdownGraphicSvg, renderMicrositeHtml } from './seoRules.js';

test('server-rendered microsite includes a canonical URL, event data and escaped content', () => {
  const html = renderMicrositeHtml({
    event: {
      id: 'event-1',
      title: 'Ignored event title',
      date: '2030-01-02T18:00:00.000Z',
      venue: 'Town Hall',
      startingPrice: 1200,
      availability: 'available',
    },
    microsite: {
      slug: 'winter-show',
      title: '<Winter show>',
      description: 'Live & local',
      coverImage: 'https://images.example.test/cover.jpg?x=1&y=2',
      faqs: [{ question: 'Where?', answer: '<At the hall>' }],
    },
  }, 'https://api.example.test/api/gatewav2/microsites/winter-show/page', 'https://gatewav.example.test');
  assert.match(html, /rel="canonical" href="https:\/\/api\.example\.test\/api\/gatewav2\/microsites\/winter-show\/page"/);
  assert.match(html, /<h1>&lt;Winter show&gt;<\/h1>/);
  assert.match(html, /Live &amp; local/);
  assert.match(html, /schema\.org\/Event/);
  assert.doesNotMatch(html, /<h1><Winter show><\/h1>/);
});

test('JSON-LD serialization cannot close its script element', () => {
  assert.equal(jsonLdScript({ name: '</script><img src=x>' }), '{"name":"\\u003c/script\\u003e\\u003cimg src=x\\u003e"}');
});

test('countdown graphic escapes event content and uses the next server lifecycle milestone', () => {
  const svg = renderCountdownGraphicSvg(
    { title: '<Opening night>', venue: 'Hall & Garden' },
    {
      status: 'tickets_available',
      timezone: 'Africa/Lagos',
      startsAt: '2030-01-02T18:00:00.000Z',
      next: { label: 'Early bird sales close', at: '2030-01-01T18:00:00.000Z' },
    },
  );
  assert.match(svg, /<svg[^>]+width="1200" height="630"/);
  assert.match(svg, /Early bird sales close/);
  assert.match(svg, /&lt;Opening night&gt;/);
  assert.match(svg, /Hall &amp; Garden/);
  assert.doesNotMatch(svg, /<Opening night>/);
  assert.doesNotMatch(svg, /spots remaining|tickets left/i);
});

test('countdown graphic bounds long event titles to the available lines', () => {
  const svg = renderCountdownGraphicSvg(
    { title: 'A very long event title that needs to be truncated without overflowing the artwork layout' },
    { status: 'schedule_pending', timezone: 'Africa/Lagos' },
  );
  assert.equal((svg.match(/<tspan /g) || []).length, 2);
  assert.match(svg, /…<\/tspan>/);
});
