import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonLdScript, renderCountdownGraphicSvg, renderDefaultOgPng, renderMicrositeHtml, resolveOgImage } from './seoRules.js';
import { shareHtml } from './discover.js';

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

test('resolveOgImage transforms Cloudinary artwork to 1200x630 without cropping and falls back to default PNG', () => {
  const img = resolveOgImage(
    'http://res.cloudinary.com/demo/image/upload/v123/event.png',
    'https://api.example.test',
    'https://api.example.test/api/gatewav2/og-default.png',
  );
  assert.equal(img.url, 'https://res.cloudinary.com/demo/image/upload/c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto/v123/event.png');
  assert.equal(img.width, 1200);
  assert.equal(img.height, 630);
  assert.equal(img.type, 'image/jpeg');

  const videoCover = resolveOgImage(
    'https://res.cloudinary.com/demo/video/upload/v123/clip.mp4',
    'https://api.example.test',
    'https://api.example.test/api/gatewav2/og-default.png',
  );
  assert.equal(videoCover.url, 'https://res.cloudinary.com/demo/video/upload/so_0,c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto/v123/clip.jpg');

  const fallback = resolveOgImage(null, 'https://api.example.test', 'https://api.example.test/api/gatewav2/og-default.png');
  assert.equal(fallback.url, 'https://api.example.test/api/gatewav2/og-default.png');
  assert.equal(fallback.type, 'image/png');
});

test('renderDefaultOgPng generates a valid 1200x630 PNG', () => {
  const png = renderDefaultOgPng();
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test('shareHtml renders Open Graph and Twitter Card metadata with original cover image and Gatewav branding', () => {
  const html = shareHtml({
    id: 'ev-99',
    title: 'Jos Jazz Night',
    description: 'Live jazz under the stars in Jos.',
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/jazz.jpg',
    date: '2026-12-06T19:00:00.000Z',
    venue: 'Plateau Pavilion',
    startingPrice: 5000,
    availability: 'available',
  }, 'https://api.example.test/api/gatewav2/events/ev-99/share');
  assert.match(html, /property="og:site_name" content="Gatewav"/);
  assert.match(html, /property="og:title" content="Jos Jazz Night · Gatewav"/);
  assert.match(html, /property="og:description" content="Live jazz under the stars in Jos\."/);
  assert.match(html, /property="og:image" content="https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto\/v1\/jazz\.jpg"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:title" content="Jos Jazz Night · Gatewav"/);
  assert.match(html, /name="twitter:image" content="https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto\/v1\/jazz\.jpg"/);
});
