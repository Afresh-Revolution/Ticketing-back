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

export function renderMicrositeHtml({ event, microsite }, canonicalUrl, frontendUrl) {
  const title = microsite.title || event.title || 'GateWav event';
  const description = String(microsite.description || event.description || `${title} on GateWav`).slice(0, 300);
  const image = microsite.coverImage || event.imageUrl || '';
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
    image: image ? [image] : undefined,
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
  <title>${escapeHtml(title)} · GateWav</title>
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <meta name="description" content="${escapeHtml(description)}" />
  <meta property="og:type" content="event" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  ${image ? `<meta property="og:image" content="${escapeHtml(image)}" />` : ''}
  <script type="application/ld+json">${jsonLdScript(jsonLd)}</script>
</head>
<body>
  <main>
    ${image ? `<img src="${escapeHtml(image)}" alt="" style="max-width:100%;height:auto" />` : ''}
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
