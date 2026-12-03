import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTicketImage, standaloneTicketHtml } from './ticketAssets.js';
import { renderTicketEmail } from './ticketTemplate.js';

test('development configuration never leaks into ticket links', () => {
  for (const frontendBaseUrl of ['http://localhost:5173', 'http://127.0.0.1:3000', 'https://localhost', 'invalid']) {
    const result = renderTicketEmail({ eventId: 'event 1' }, { frontendBaseUrl });
    assert.match(result.html, /https:\/\/gatewav.com\/#\/event\/event%201/);
    assert.doesNotMatch(result.text, /localhost|127\.0\.0\.1/);
  }
});
test('image is embedded in email and self-contained in downloaded HTML', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3XcAAAAASUVORK5CYII=', 'base64');
  const asset = await loadTicketImage('https://res.cloudinary.com/demo/image/upload/event.png', async () =>
    new Response(png, { headers: { 'content-type': 'image/png' } }));
  assert.ok(asset);
  const { html } = renderTicketEmail({ eventId: 'test' }, { eventImageSrc: 'cid:gatewav-event' });
  assert.match(html, /src="cid:gatewav-event"/);
  const file = standaloneTicketHtml(html, [asset]);
  assert.match(file, /src="data:image\/png;base64,/);
  assert.doesNotMatch(file, /cid:|res.cloudinary.com/);
  assert.deepEqual(Buffer.from(asset.content, 'base64'), png);
});
test('image failures are bounded and do not prevent ticket delivery', async () => {
  const url = 'https://res.cloudinary.com/demo/image/upload/event.png';
  assert.equal(await loadTicketImage(url, async () => new Response('missing', { status: 404 })), null);
  assert.equal(await loadTicketImage(url, async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })), null);
  assert.equal(await loadTicketImage(url, async () => { throw new Error('timeout'); }), null);
  assert.equal(await loadTicketImage('http://127.0.0.1/image', () => { throw new Error('must not fetch'); }), null);
  assert.equal(await loadTicketImage(url, async () => new Response('large', { headers: { 'content-type': 'image/png', 'content-length': '9999999' } })), null);
});
