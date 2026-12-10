import { lagosDateRange, eventInterval } from './discoveryRules.js';
import { escapeHtml, jsonLdScript, renderMicrositeHtml, renderSocialMetaTags, resolveOgImage } from './seoRules.js';
import { query } from '../../shared/config/db.js';
import { loadEvent } from './access.js';

const PAGE_MAX = 100;

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const r = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

function weekendRange(now = new Date()) {
  const day = now.getDay();
  const fridayOffset = day <= 5 ? 5 - day : 5 - day;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (day === 0) start.setDate(start.getDate() - 2);
  else if (day === 6) start.setDate(start.getDate() - 1);
  else start.setDate(start.getDate() + fridayOffset);
  if (day >= 1 && day <= 4) {
    // upcoming Friday
  }
  const end = new Date(start);
  end.setDate(start.getDate() + 2);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function whenRange(when,from,to) { return lagosDateRange(when,from,to); }

function availabilityOf(row) {
  const status = String(row.listingStatus || 'published').toLowerCase();
  const capacity = num(row.capacity);
  const sold = num(row.sold);
  if (row.startingPrice === null) return 'sold_out';
  if (status === 'cancelled') return 'cancelled';
  if (!row.isPublished && status !== 'cancelled') return 'unpublished';
  // A zero-capacity event has no inventory. Do not treat zero as unlimited.
  if (capacity <= 0 || sold >= capacity) return 'sold_out';
  if (capacity > 0 && capacity - sold <= Math.max(3, Math.round(capacity * 0.1))) return 'limited';
  return 'available';
}

function eventHasEnded(row) {
  const until = row.isRecurring && row.recurrenceUntil ? row.recurrenceUntil : row.endDate || row.date;
  if (!until) return false;
  const end = new Date(until);
  if (Number.isNaN(end.getTime())) return false;
  end.setHours(23, 59, 59, 999);
  return end.getTime() < Date.now();
}

function imageUrlsOf(row) {
  let imageUrls = row.imageUrls;
  if (typeof imageUrls === 'string') {
    try {
      imageUrls = JSON.parse(imageUrls);
    } catch {
      imageUrls = [];
    }
  }
  if (!Array.isArray(imageUrls)) imageUrls = [];
  return imageUrls.map((url) => String(url || '').trim()).filter(Boolean).slice(0, 3);
}

function publicEvent(row, originLat, originLng) {
  const imageUrls = imageUrlsOf(row);
  const availability = availabilityOf(row);
  const distanceKm =
    originLat != null && originLng != null && row.latitude != null && row.longitude != null
      ? Math.round(haversineKm(originLat, originLng, Number(row.latitude), Number(row.longitude)) * 10) / 10
      : null;
  return {
    id: String(row.id),
    title: row.title,
    date: row.date,
    endDate: row.endDate ?? null,
    startTime: row.startTime ?? null,
    endTime: row.endTime ?? null,
    category: row.category || 'Other',
    location: row.location || row.venue || '',
    venue: row.venue ?? null,
    city: row.city || null,
    citySlug: row.citySlug || null,
    price: num(row.startingPrice ?? row.price),
    startingPrice: num(row.startingPrice ?? row.price),
    currency: 'NGN',
    priceBasis: 'Ticket price; final discounts and total confirmed at checkout',
    sessionId: row.sessionId || null,
    imageUrl: imageUrls[0] || row.imageUrl || null,
    imageUrls: imageUrls.length ? imageUrls : row.imageUrl ? [row.imageUrl] : [],
    organizer: row.organizer || null,
    verifiedOrganizer: Boolean(row.verifiedOrganizer),
    availability,
    purchasable: availability === 'available' || availability === 'limited',
    eventType: row.eventType || row.format || 'in-person',
    format: row.format || row.eventType || 'in-person',
    isRecurring: Boolean(row.isRecurring),
    recurrenceFrequency: row.recurrenceFrequency || 'none',
    recurrenceWeekday: row.recurrenceWeekday || null,
    recurrenceUntil: row.recurrenceUntil || null,
    accessibility: row.accessibility || null,
    skillLevel: row.skillLevel || null,
    timezone: row.timezone || 'Africa/Lagos',
    distanceKm,
    ticketsSold: num(row.sold),
    isTrending: Boolean(row.isTrending),
  };
}

export async function listCities() {
  const result = await query(
    `SELECT slug, name, state, country, timezone, latitude, longitude, "isPilot"
     FROM "City" ORDER BY "isPilot" DESC, name ASC`,
  );
  return result.rows || [];
}

async function verifiedCreatorIds() {
  const result = await query(
    `SELECT DISTINCT "userId" FROM "VerificationCase" WHERE status = 'approved'`,
  ).catch(() => ({ rows: [] }));
  return new Set((result.rows || []).map((r) => String(r.userId)));
}

export async function eventsByIds(ids) {
  const unique = [...new Set((ids || []).map((id) => String(id).trim()).filter(Boolean))].slice(0, 100);
  if (!unique.length) return [];
  const placeholders = unique.map((_, index) => `$${index + 1}`).join(', ');
  const result = await query(
    `SELECT e.*,
        COALESCE((
          SELECT MIN(tt.price)::int FROM "TicketType" tt WHERE tt."eventId"::text = e.id::text
         AND tt.quantity > 0
         AND (tt.sales_from IS NULL OR tt.sales_from<=now()) AND (tt.sales_until IS NULL OR tt.sales_until>now())
         AND tt.quantity > COALESCE((SELECT SUM(ix.quantity) FROM "OrderItem" ix JOIN "Order" ox ON ox.id=ix."orderId"
           WHERE ix."ticketTypeId"=tt.id AND (ox.status IN ('paid','completed','success') OR
            (ox.status IN ('pending','partially_paid') AND ox.hold_expires_at>now()))),0)
        ), NULL) AS "startingPrice"
     FROM "Event" e
     WHERE e.id::text IN (${placeholders})`,
    unique,
  ).catch(async (err) => {
    console.error('[gatewav2] eventsByIds', err.message);
    return query(`SELECT e.* FROM "Event" e WHERE e.id::text IN (${placeholders})`, unique);
  });
  const byId = new Map((result.rows || []).map((row) => [String(row.id), publicEvent(row, null, null)]));
  return unique.map((id) => byId.get(id)).filter(Boolean);
}

export async function searchEvents(params) {
  const partyQuantity=Number(params.quantity||1);
  if(!Number.isSafeInteger(partyQuantity)||partyQuantity<1||partyQuantity>100)throw Object.assign(new Error('Choose 1 to 100 tickets'),{statusCode:400});
  if(params.when&&!['today','tonight','weekend','range','next_month'].includes(params.when))throw Object.assign(new Error('Invalid date filter'),{statusCode:400});
  if(params.afterTime&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(params.afterTime)))throw Object.assign(new Error('Invalid time filter'),{statusCode:400});
  if(params.maxPrice!=null&&params.maxPrice!==''&&(!Number.isFinite(Number(params.maxPrice))||Number(params.maxPrice)<0))throw Object.assign(new Error('Invalid budget'),{statusCode:400});
  const page = Math.max(1, Math.trunc(num(params.page, 1)));
  const pageSize = Math.min(PAGE_MAX, Math.max(1, Math.trunc(num(params.pageSize, 20))));
  const idFilter = params.ids
    ? new Set(String(params.ids).split(',').map((id) => id.trim()).filter(Boolean))
    : null;
  const idList = idFilter ? [...idFilter] : null;
  const pastOnly = params.past === 'true' || params.past === true;
  const result = await query(
    `SELECT
       e.*,e.date::text AS date,e."endDate"::text AS "endDate",
       COALESCE((
         SELECT MIN(tt.price)::int FROM "TicketType" tt WHERE tt."eventId"::text = e.id::text
         AND tt.quantity > 0
         AND (tt.sales_from IS NULL OR tt.sales_from<=now()) AND (tt.sales_until IS NULL OR tt.sales_until>now())
         AND tt.quantity >= ${partyQuantity} + COALESCE((SELECT SUM(ix.quantity) FROM "OrderItem" ix JOIN "Order" ox ON ox.id=ix."orderId"
           WHERE ix."ticketTypeId"=tt.id AND (ox.status IN ('paid','completed','success') OR
            (ox.status IN ('pending','partially_paid') AND ox.hold_expires_at>now()))),0)
       ), NULL) AS "startingPrice",
       COALESCE((
         SELECT SUM(tt.quantity)::int FROM "TicketType" tt WHERE tt."eventId"::text = e.id::text
       ), 0) AS capacity,
       COALESCE((
         SELECT SUM(oi.quantity)::int
         FROM "Order" o
         JOIN "OrderItem" oi ON oi."orderId"::text = o.id::text
         WHERE o."eventId"::text = e.id::text
           AND LOWER(COALESCE(o.status, '')) IN ('paid', 'completed', 'success')
       ), 0) AS sold
     FROM "Event" e
     WHERE e."isPublished" = TRUE
       AND LOWER(COALESCE(e."listingStatus", 'published')) NOT IN ('cancelled','draft','unpublished')
       AND COALESCE(to_jsonb(e)->>'visibility','public') NOT IN ('private','invite_only','circle')
       ${idList ? 'AND e.id::text = ANY($1::text[])' : ''}
     ORDER BY
       CASE
         WHEN COALESCE(e."recurrenceUntil", e."endDate", e."date") IS NULL THEN ${pastOnly ? 1 : 0}
         WHEN COALESCE(e."recurrenceUntil", e."endDate", e."date") >= CURRENT_DATE THEN ${pastOnly ? 1 : 0}
         ELSE ${pastOnly ? 0 : 1}
       END ASC,
       e."date" ${pastOnly ? 'DESC' : 'ASC'} NULLS LAST
     `,
    idList ? [idList] : [],
  );

  const verified = params.verified === 'true' || params.verified === true ? await verifiedCreatorIds() : null;
  const range = whenRange(params.when, params.from, params.to);
  const q = String(params.q || '').trim().toLowerCase();
  const city = String(params.city || '').trim().toLowerCase();
  const category = String(params.category || '').trim().toLowerCase();
  const maxPrice = params.maxPrice != null && params.maxPrice !== '' ? num(params.maxPrice, NaN) : null;
  const originLat = params.lat != null && params.lat !== '' ? num(params.lat, NaN) : null;
  const originLng = params.lng != null && params.lng !== '' ? num(params.lng, NaN) : null;
  const radius = params.radiusKm != null && params.radiusKm !== '' ? num(params.radiusKm, NaN) : null;
  const hasOrigin = Number.isFinite(originLat) && Number.isFinite(originLng);

  const sessions = (await query(`SELECT * FROM "EventSession" WHERE status <> 'cancelled' ORDER BY "startsAt",id`)).rows;
  const byEvent = new Map();
  for(const session of sessions) {const key=String(session.eventId);if(!byEvent.has(key))byEvent.set(key,[]);byEvent.get(key).push(session);}
  let rows = result.rows || [];
  rows = rows.map(row=>{
    if(!row.isRecurring)return row;
    const occurrence=(byEvent.get(String(row.id))||[]).find(s=>{
      const start=new Date(s.startsAt);const end=new Date(s.endsAt||s.startsAt);
      return range ? (params.dateMode==='overlap'?end>range.start&&start<range.end:start>=range.start&&start<range.end) : end>new Date();
    });
    return occurrence?{...row,date:occurrence.startsAt,endDate:occurrence.endsAt,sessionId:occurrence.id}:null;
  }).filter(Boolean);
  rows = rows.filter((row) => {
    if (idFilter && !idFilter.has(String(row.id))) return false;
    if (pastOnly) {
      if (!eventHasEnded(row)) return false;
    } else if (params.includePast !== 'true' && eventInterval(row).end < new Date()) return false;
    const listing = String(row.listingStatus || 'published').toLowerCase();
    if (['draft','cancelled','unpublished'].includes(listing)) return false;
    if (params.includeCancelled !== 'true' && listing === 'cancelled' && params.when) {
      /* cancelled still listed unless a caller asks to hide them */
    }
    if (city) {
      const blob = `${row.city || ''} ${row.citySlug || ''} ${row.location || ''} ${row.venue || ''}`.toLowerCase();
      if (row.citySlug?.toLowerCase() !== city && !blob.includes(city.replace(/-/g, ' ')) && !blob.includes(city)) {
        return false;
      }
    }
    if (category && category !== 'all' && String(row.category || '').toLowerCase() !== category) return false;
    if (q) {
      const blob = `${row.title || ''} ${row.location || ''} ${row.organizer || ''} ${row.category || ''}`.toLowerCase();
      if (!blob.includes(q)) return false;
    }
    if ((params.free === 'true' || maxPrice != null) && row.startingPrice == null) return false;
    if (params.free === 'true') {
      const price = num(row.startingPrice ?? row.price);
      if (price > 0) return false;
    }
    if (maxPrice != null) {
      if(!Number.isFinite(maxPrice)||maxPrice<0)throw new Error('Invalid ticket budget');
      const quantity=params.budgetBasis==='party'?Number(params.quantity||1):1;
      if(!Number.isInteger(quantity)||quantity<1||quantity>100)throw new Error('Invalid party size');
      const price=num(row.startingPrice ?? row.price)*quantity;
      if(params.priceComparison==='lt'?price>=maxPrice:price>maxPrice)return false;
    }
    if(params.venue && !String(row.venue||'').toLowerCase().includes(String(params.venue).toLowerCase()))return false;
    if(params.organizer && !String(row.organizer||'').toLowerCase().includes(String(params.organizer).toLowerCase()))return false;
    if(params.afterTime && (!eventInterval(row).localTime || eventInterval(row).localTime<=String(params.afterTime)))return false;
    if (params.recurring === 'true' && !row.isRecurring) return false;
    if (params.format && String(row.format || row.eventType || '').toLowerCase() !== String(params.format).toLowerCase()) {
      return false;
    }
    if (params.accessibility === 'true' && !String(row.accessibility || '').trim()) return false;
    if (verified && !verified.has(String(row.createdBy))) return false;
    if (range && row.date) {
      const {start:when,end}=eventInterval(row);
      if (Number.isNaN(when.getTime()) || (params.dateMode==='overlap' ? end<=range.start||when>=range.end : when<range.start||when>=range.end)) return false;
    }
    if (hasOrigin && Number.isFinite(radius)) {
      if (row.latitude == null || row.longitude == null) {
        if (!city) return false;
      } else if (haversineKm(originLat, originLng, Number(row.latitude), Number(row.longitude)) > radius) {
        return false;
      }
    }
    return true;
  });

  rows.sort((a, b) => {
    if (pastOnly && Boolean(a.isTrending) !== Boolean(b.isTrending)) return a.isTrending ? -1 : 1;
    const av = availabilityOf(a) === 'cancelled' ? 1 : 0;
    const bv = availabilityOf(b) === 'cancelled' ? 1 : 0;
    if (av !== bv) return av - bv;
    const diff = new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime();
    return (pastOnly ? -diff : diff) || String(a.id).localeCompare(String(b.id));
  });

  const total = rows.length;
  const slice = rows.slice((page - 1) * pageSize, page * pageSize).map((row) =>
    publicEvent(row, hasOrigin ? originLat : null, hasOrigin ? originLng : null),
  );
  return { events: slice, page, pageSize, total };
}

export async function collectionBySlug(slug) {
  const found = await query(`SELECT * FROM "CuratedCollection" WHERE slug = $1 AND "isPublished" = TRUE`, [
    slug,
  ]);
  const collection = found.rows?.[0];
  if (!collection) {
    const match = /^this-weekend-in-([a-z0-9-]+)$/.exec(String(slug || '').toLowerCase());
    if (!match) return null;
    const cities = await listCities();
    const city = cities.find((item) => String(item.slug).toLowerCase() === match[1]);
    if (!city) return null;
    const weekend = await searchEvents({
      city: city.slug,
      when: 'weekend',
      page: 1,
      pageSize: 30,
    });
    return {
      id: `col_this_weekend_${city.slug}`,
      slug: `this-weekend-in-${city.slug}`,
      title: `This Weekend in ${city.name}`,
      description: `Published events in ${city.name} this weekend.`,
      citySlug: city.slug,
      kind: 'weekend',
      events: weekend.events,
    };
  }
  const pinned = await query(
    `SELECT "eventId" FROM "CollectionEvent" WHERE "collectionId" = $1 ORDER BY "sortOrder" ASC, "eventId" ASC`,
    [collection.id],
  );
  const ids = (pinned.rows || []).map((r) => String(r.eventId));
  let events = [];
  if (ids.length) {
    const pinnedSearch = await searchEvents({ page: 1, pageSize: 30, ids: ids.join(',') });
    const byId = new Map(pinnedSearch.events.map((e) => [e.id, e]));
    events = ids.map((id) => byId.get(id)).filter(Boolean);
  }
  if (!events.length && collection.kind === 'weekend') {
    const weekend = await searchEvents({
      city: collection.citySlug || 'jos',
      when: 'weekend',
      page: 1,
      pageSize: 30,
    });
    events = weekend.events;
  }
  return {
    id: collection.id,
    slug: collection.slug,
    title: collection.title,
    description: collection.description,
    citySlug: collection.citySlug,
    kind: collection.kind,
    events,
  };
}

export async function listCollections() {
  const result = await query(
    `SELECT id, slug, title, "citySlug", description, kind FROM "CuratedCollection"
     WHERE "isPublished" = TRUE ORDER BY "sortOrder" ASC, title ASC`,
  );
  return result.rows || [];
}

export async function publicEventDetail(eventId, { includePast = false } = {}) {
  const event = await loadEvent(eventId);
  if (!event || event.isPublished !== true || ['cancelled','draft','unpublished'].includes(String(event.listingStatus)) || ['private','invite_only','circle'].includes(event.visibility)) return null;
  const searched = await searchEvents({
    page: 1,
    pageSize: 1,
    ids: String(event.id),
    ...(includePast ? { includePast: 'true' } : {}),
  });
  const base = searched.events[0];
  if(!base)return null;
  return {
    ...base,
    description: event.description || '',
    safetyNotes: event.safetyNotes || null,
    contactNotes: event.contactNotes || null,
    ageGuidance: event.ageGuidance || null,
    skillLevel: event.skillLevel || null,
    accessibility: event.accessibility || null,
    timezone: event.timezone || 'Africa/Lagos',
    terms: 'Tickets are sold per person. Fees shown before payment are the amount charged. Refunds follow the event refund policy and are not instant.',
  };
}

export async function publicMicrositeBySlug(slug) {
  const result = await query(
    `SELECT "eventId", slug, title, description, "coverImage", "themeColor", faqs
     FROM "EventMicrosite" WHERE slug = $1 LIMIT 1`,
    [String(slug)],
  );
  const microsite = result.rows?.[0];
  if (!microsite) return null;
  const event = await publicEventDetail(microsite.eventId);
  if (!event) return null;
  return { event, microsite };
}

export async function listPublicMicrositeSlugs() {
  const result = await query(
    `SELECT m.slug
     FROM "EventMicrosite" m
     JOIN "Event" e ON e.id::text = m."eventId"
     WHERE e."isPublished" IS TRUE
       AND COALESCE(e."listingStatus", 'published') NOT IN ('cancelled', 'draft', 'unpublished')
       AND COALESCE(to_jsonb(e)->>'visibility', 'public') NOT IN ('private', 'invite_only', 'circle')
     ORDER BY m.slug`,
  );
  return (result.rows || []).map((row) => row.slug);
}

export function frontendBase() {
  const raw = (process.env.FRONTEND_BASE_URL || process.env.FRONTEND_URL || 'https://gatewav.com').replace(/\/$/, '');
  if (/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(raw) && process.env.NODE_ENV === 'production') {
    return 'https://gatewav.com';
  }
  return raw;
}

export function canonicalApiBase() {
  return (process.env.PUBLIC_API_ORIGIN || 'https://ticketing-back.onrender.com').replace(/\/$/, '');
}

export function micrositeHtml(result, canonicalUrl) {
  return renderMicrositeHtml(result, canonicalUrl, frontendBase(), canonicalApiBase());
}

export function shareHtml(event, canonicalUrl) {
  const base = frontendBase();
  const apiBase = canonicalApiBase();
  const url = `${base}/event/${encodeURIComponent(event.id)}`;
  const appRedirectUrl = `${base}/#/event/${encodeURIComponent(event.id)}`;
  const canonical = canonicalUrl || url;
  const image = resolveOgImage(
    [event.imageUrl, ...(Array.isArray(event.imageUrls) ? event.imageUrls : [])],
    apiBase,
  ) || {
    url: `${apiBase}/api/gatewav2/og-default.png`,
    type: 'image/png',
    width: 1200,
    height: 630,
  };
  const title = String(event.title || 'GateWav Event').replace(/\s+/g, ' ').trim().slice(0, 140);
  const dateLabel = event.date && !Number.isNaN(new Date(event.date).getTime())
    ? new Intl.DateTimeFormat('en-NG', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: event.timezone || 'Africa/Lagos',
      }).format(new Date(event.date))
    : '';
  const cityLabel = String(event.city || event.citySlug || '').trim();
  const priceNum = Number(event.startingPrice ?? event.price);
  const priceLabel = event.purchasable === false
    ? 'Unavailable'
    : Number.isFinite(priceNum) && priceNum > 0
      ? `Tickets from ₦${priceNum.toLocaleString('en-NG')}`
      : 'Free entry';
  const venueLabel = String(event.venue || event.location || '').trim();
  const metaLine = [dateLabel, venueLabel || cityLabel, priceLabel].filter(Boolean).join(' · ');
  const rawDescription = String(event.description || '').replace(/\s+/g, ' ').trim();
  const description = (rawDescription || metaLine || `Experience ${title} on GateWav`).slice(0, 200);
  const json = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    startDate: event.date || undefined,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus:
      event.availability === 'cancelled'
        ? 'https://schema.org/EventCancelled'
        : 'https://schema.org/EventScheduled',
    location: {
      '@type': 'Place',
      name: event.venue || event.location || event.citySlug || 'Venue',
      address: event.location || undefined,
    },
    image: image ? [image.url] : undefined,
    description,
    offers: {
      '@type': 'Offer',
      price: event.startingPrice ?? event.price ?? 0,
      priceCurrency: 'NGN',
      availability:
        event.availability === 'sold_out'
          ? 'https://schema.org/SoldOut'
          : 'https://schema.org/InStock',
      url,
    },
  };
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" href="${escapeHtml(base)}/favicon.ico?v=gw-gateway-2026-05" sizes="any" />
  <link rel="icon" type="image/png" sizes="32x32" href="${escapeHtml(base)}/favicon-32x32.png?v=gw-gateway-2026-05" />
  <link rel="apple-touch-icon" sizes="180x180" href="${escapeHtml(base)}/apple-touch-icon.png?v=gw-gateway-2026-05" />
  <title>${escapeHtml(title)} · GateWav</title>
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  ${renderSocialMetaTags({ title, description, canonicalUrl: canonical, image, siteName: 'GateWav', includeSiteInTitle: false })}
  <script type="application/ld+json">${jsonLdScript(json)}</script>
  <script>window.location.replace(${jsonLdScript(appRedirectUrl)} + window.location.search);</script>
</head>
<body>
  <main>
    ${image ? `<img src="${escapeHtml(image.url)}" alt="${escapeHtml(title)}" style="max-width:100%;height:auto" />` : ''}
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(description)}</p>
    <p><a href="${escapeHtml(appRedirectUrl)}">View event and tickets</a></p>
    <p>No account is required to view this public listing.</p>
  </main>
</body>
</html>`;
}
