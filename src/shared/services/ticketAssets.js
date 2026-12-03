export function publicTicketBase(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password &&
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.hostname.endsWith('.localhost')) {
      return url.origin;
    }
  } catch { /* Use the public website when development configuration is supplied. */ }
  return 'https://gatewav.com';
}

// Only fetch images from our public asset hosts, never arbitrary internal URLs.
export async function loadTicketImage(value, fetchImage = fetch) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['res.cloudinary.com', 'gatewav.com', 'www.gatewav.com'].includes(url.hostname)) return null;
    const response = await fetchImage(url.href, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!response.ok) return null;
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) return null;
    const limit = 5 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > limit) return null;
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > limit) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(chunk));
    }
    if (!size) return null;
    return { filename: 'gatewav-event.' + ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[type]),
      content: Buffer.concat(chunks).toString('base64'), content_type: type, content_id: 'gatewav-event' };
  } catch { return null; }
}

export function standaloneTicketHtml(html, attachments) {
  for (const attachment of attachments) {
    if (attachment.content_id) html = html.replaceAll(`cid:${attachment.content_id}`, `data:${attachment.content_type};base64,${attachment.content}`);
  }
  return html;
}
