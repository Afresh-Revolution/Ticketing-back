import { deflateSync } from 'node:zlib';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

export function jsonLdScript(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => ({
    '<': '\\u003c',
    '>': '\\u003e',
    '&': '\\u0026',
    '\u2028': '\\u2028',
    '\u2029': '\\u2029',
  })[character]);
}

function formatCountdownDate(value, timezone) {
  if (!value) return 'Date to be announced';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Date to be announced';
  try {
    return new Intl.DateTimeFormat('en-NG', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: timezone || 'Africa/Lagos',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function svgLines(value, maxLength, maxLines) {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  let truncated = false;
  for (let word of words) {
    if (word.length > maxLength) {
      word = `${word.slice(0, maxLength - 1)}…`;
      truncated = true;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxLength || !line) {
      line = candidate;
    } else {
      lines.push(line);
      if (lines.length === maxLines) {
        truncated = true;
        break;
      }
      line = word;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (truncated && lines.length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, maxLength - 1).trimEnd()}…`;
  }
  return lines.length ? lines : ['GateWav event'];
}

export function renderCountdownGraphicSvg(event, lifecycleData) {
  const title = String(event.title || 'GateWav event').slice(0, 240);
  const titleLines = svgLines(title, 34, 2);
  const status = String(lifecycleData?.status || 'schedule_pending');
  const statusLabel = status === 'cancelled'
    ? 'EVENT CANCELLED'
    : status === 'postponed'
      ? 'EVENT POSTPONED'
      : status === 'completed'
        ? 'EVENT COMPLETED'
        : status === 'schedule_pending'
          ? 'DATE TO BE ANNOUNCED'
          : lifecycleData?.next?.label || 'COUNTDOWN TO EVENT';
  const date = formatCountdownDate(
    lifecycleData?.next?.at || lifecycleData?.startsAt,
    lifecycleData?.timezone || event.timezone,
  );
  const venue = String(event.venue || event.location || event.citySlug || 'Location to be announced').slice(0, 120);
  const description = `${title}. ${statusLabel}. ${date}. ${venue}.`;
  const titleMarkup = titleLines
    .map((line, index) => `<tspan x="96" dy="${index === 0 ? 0 : 62}">${escapeHtml(line)}</tspan>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-labelledby="title description">
  <title id="title">${escapeHtml(title)} · GateWav countdown</title>
  <desc id="description">${escapeHtml(description)}</desc>
  <defs>
    <linearGradient id="background" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#101522" />
      <stop offset="100%" stop-color="#262044" />
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#57d8d0" />
      <stop offset="100%" stop-color="#a68bfa" />
    </linearGradient>
  </defs>
  <rect width="1200" height="630" rx="28" fill="url(#background)" />
  <circle cx="1110" cy="80" r="220" fill="#a68bfa" opacity=".12" />
  <circle cx="90" cy="610" r="210" fill="#57d8d0" opacity=".10" />
  <rect x="96" y="88" width="108" height="8" rx="4" fill="url(#accent)" />
  <text x="96" y="148" fill="#91eee7" font-family="Arial, sans-serif" font-size="24" font-weight="700" letter-spacing="3">GATEWAV · COUNTDOWN</text>
  <text x="96" y="270" fill="#ffffff" font-family="Arial, sans-serif" font-size="58" font-weight="700">${titleMarkup}</text>
  <text x="96" y="430" fill="#91eee7" font-family="Arial, sans-serif" font-size="24" font-weight="700">${escapeHtml(statusLabel.toUpperCase())}</text>
  <text x="96" y="478" fill="#ffffff" font-family="Arial, sans-serif" font-size="30" font-weight="600">${escapeHtml(date)}</text>
  <text x="96" y="528" fill="#c6c4d2" font-family="Arial, sans-serif" font-size="22">${escapeHtml(venue)}</text>
  <text x="1104" y="570" text-anchor="end" fill="#c6c4d2" font-family="Arial, sans-serif" font-size="18">gatewav.com</text>
</svg>`;
}

let cachedDefaultOgPng = null;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Generates a 1200x630 Gatewav branded PNG fallback for events without cover images. */
export function renderDefaultOgPng() {
  if (cachedDefaultOgPng) return cachedDefaultOgPng;
  const width = 1200;
  const height = 630;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    const t = y / (height - 1);
    const r = Math.round(16 + (38 - 16) * t);
    const g = Math.round(21 + (32 - 21) * t);
    const b = Math.round(34 + (68 - 34) * t);
    const isAccentBar = y >= 292 && y <= 302;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      if (isAccentBar && x >= 460 && x <= 740) {
        const at = (x - 460) / 280;
        raw[px] = Math.round(87 + (166 - 87) * at);
        raw[px + 1] = Math.round(216 + (139 - 216) * at);
        raw[px + 2] = Math.round(208 + (250 - 208) * at);
      } else {
        raw[px] = r;
        raw[px + 1] = g;
        raw[px + 2] = b;
      }
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(raw, { level: 6 });
  cachedDefaultOgPng = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return cachedDefaultOgPng;
}

function toPublicHttpsUrl(value, apiOrigin) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) {
    const base = String(apiOrigin || 'https://ticketing-back.onrender.com').replace(/\/$/, '');
    return `${base.replace(/^http:\/\/(?!localhost|127\.0\.0\.1)/i, 'https://')}${raw}`;
  }
  if (/^https:\/\//i.test(raw)) return raw;
  if (/^http:\/\//i.test(raw)) {
    return /^http:\/\/(localhost|127\.0\.0\.1)\b/i.test(raw) ? raw : raw.replace(/^http:\/\//i, 'https://');
  }
  return '';
}

function isVideoAssetUrl(url) {
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.includes('/video/upload/')) return true;
  return /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|3gp|ts|mts|ogv|mpeg|mpg)$/.test(clean);
}

/**
 * Resolves a publicly accessible 1200x630 HTTPS image URL for Open Graph / Twitter Cards
 * without cropping or distorting original artwork, falling back to Gatewav's default image.
 */
export function resolveOgImage(candidates, apiOrigin, defaultImageUrl) {
  const fallback = toPublicHttpsUrl(defaultImageUrl, apiOrigin) || 'https://ticketing-back.onrender.com/api/gatewav2/og-default.png';
  const list = Array.isArray(candidates) ? candidates : [candidates];
  for (const candidate of list) {
    const url = toPublicHttpsUrl(candidate, apiOrigin);
    if (!url) continue;
    if (url.includes('res.cloudinary.com')) {
      if (url.includes('/video/upload/')) {
        const transformed = url
          .replace('/video/upload/', '/video/upload/so_0,c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto/')
          .replace(/\.[a-z0-9]+(\?.*)?$/i, '.jpg$1');
        return { url: transformed, type: 'image/jpeg', width: 1200, height: 630 };
      }
      if (url.includes('/image/upload/')) {
        const transformed = url.replace(
          '/image/upload/',
          '/image/upload/c_pad,w_1200,h_630,b_rgb:101522,f_jpg,q_auto/',
        );
        return { url: transformed, type: 'image/jpeg', width: 1200, height: 630 };
      }
    }
    if (isVideoAssetUrl(url)) continue;
    const clean = url.split('?')[0].toLowerCase();
    const type = clean.endsWith('.png')
      ? 'image/png'
      : clean.endsWith('.webp')
        ? 'image/webp'
        : clean.endsWith('.svg')
          ? 'image/svg+xml'
          : 'image/jpeg';
    return { url, type, width: 1200, height: 630 };
  }
  return { url: fallback, type: 'image/png', width: 1200, height: 630 };
}

export function renderSocialMetaTags({ title, description, canonicalUrl, image, siteName = 'Gatewav' }) {
  const shortDesc = String(description || `Experience ${title} on ${siteName}`).replace(/\s+/g, ' ').trim().slice(0, 200);
  const ogTitle = `${title} · ${siteName}`;
  return [
    `<meta name="description" content="${escapeHtml(shortDesc)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(siteName)}" />`,
    `<meta property="og:locale" content="en_NG" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(ogTitle)}" />`,
    `<meta property="og:description" content="${escapeHtml(shortDesc)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(image.url)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtml(image.url)}" />`,
    image.type ? `<meta property="og:image:type" content="${escapeHtml(image.type)}" />` : '',
    `<meta property="og:image:width" content="${image.width || 1200}" />`,
    `<meta property="og:image:height" content="${image.height || 630}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(title)} — ${escapeHtml(siteName)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(ogTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(shortDesc)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image.url)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(title)} — ${escapeHtml(siteName)}" />`,
  ].filter(Boolean).join('\n  ');
}

export function renderMicrositeHtml({ event, microsite }, canonicalUrl, frontendUrl, apiOrigin = '') {
  const title = microsite.title || event.title || 'GateWav event';
  const description = String(microsite.description || event.description || `Experience ${title} on Gatewav`).replace(/\s+/g, ' ').trim().slice(0, 300);
  const defaultImage = process.env.GATEWAV_DEFAULT_OG_IMAGE || `${(apiOrigin || 'https://ticketing-back.onrender.com').replace(/\/$/, '')}/api/gatewav2/og-default.png`;
  const image = resolveOgImage(
    [microsite.coverImage, event.imageUrl, ...(Array.isArray(event.imageUrls) ? event.imageUrls : [])],
    apiOrigin,
    defaultImage,
  );
  const ticketUrl = `${frontendUrl}/#/event/${encodeURIComponent(event.id)}`;
  const faqs = Array.isArray(microsite.faqs) ? microsite.faqs : [];
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: title,
    description,
    startDate: event.date || undefined,
    eventStatus: event.availability === 'cancelled'
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    location: {
      '@type': 'Place',
      name: event.venue || event.location || event.citySlug || 'Venue',
      address: event.location || undefined,
    },
    image: [image.url],
    offers: {
      '@type': 'Offer',
      price: event.startingPrice ?? event.price ?? 0,
      priceCurrency: 'NGN',
      availability: event.availability === 'sold_out'
        ? 'https://schema.org/SoldOut'
        : 'https://schema.org/InStock',
      url: ticketUrl,
    },
  };
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Gatewav</title>
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  ${renderSocialMetaTags({ title, description, canonicalUrl, image })}
  <script type="application/ld+json">${jsonLdScript(jsonLd)}</script>
</head>
<body>
  <main>
    <img src="${escapeHtml(image.url)}" alt="${escapeHtml(title)}" style="max-width:100%;height:auto" />
    <h1>${escapeHtml(title)}</h1>
    ${event.date ? `<p>${escapeHtml(new Date(event.date).toLocaleString('en-NG', { timeZone: event.timezone || 'Africa/Lagos' }))}</p>` : ''}
    <p>${escapeHtml(event.venue || event.location || 'Venue details coming soon')}</p>
    <p>${escapeHtml(description)}</p>
    ${faqs.map((faq) => `<section><h2>${escapeHtml(faq.question)}</h2><p>${escapeHtml(faq.answer)}</p></section>`).join('\n')}
    <p><a href="${escapeHtml(ticketUrl)}">View event and tickets</a></p>
  </main>
</body>
</html>`;
}
