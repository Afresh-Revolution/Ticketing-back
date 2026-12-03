import { createId, query } from '../../shared/config/db.js';
import { assertManager, httpError, userIdOf } from './access.js';

function text(value, field, max, required = false) {
  const normalized = String(value ?? '').trim();
  if ((required && normalized.length < 2) || normalized.length > max) {
    throw httpError(400, `${field} is invalid`);
  }
  return normalized;
}

function list(value, maxItems, maxLength) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw httpError(400, 'List contains too many entries');
  return [...new Set(value.map((item) => text(item, 'List item', maxLength, true)))];
}

function money(value, field) {
  if (value == null || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000_000) {
    throw httpError(400, `${field} must be a positive amount`);
  }
  return Math.round(amount * 100) / 100;
}

async function ownedVendor(req) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to manage a vendor profile');
  const result = await query(`SELECT * FROM "VendorProfile" WHERE "userId" = $1 LIMIT 1`, [userId]);
  if (!result.rows[0]) throw httpError(404, 'Create a vendor profile first');
  return result.rows[0];
}

export async function listVerifiedVendors({ category = '', city = '' } = {}) {
  const categoryFilter = String(category).trim();
  const cityFilter = String(city).trim();
  const result = await query(
    `SELECT v.id, v."businessName", v.bio, v.location, v.categories, v.portfolio,
       s.id AS "serviceId", s.title AS "serviceTitle", s.category AS "serviceCategory",
       s.description AS "serviceDescription", s."priceFrom", s."priceTo", s.currency, s.availability
     FROM "VendorProfile" v JOIN "VendorService" s ON s."vendorId" = v.id
     WHERE v."verificationStatus" = 'verified' AND s.status = 'published'
       AND ($1 = '' OR LOWER(s.category) = LOWER($1))
       AND ($2 = '' OR LOWER(v.location) LIKE '%' || LOWER($2) || '%')
     ORDER BY v."businessName", s.title LIMIT 100`,
    [categoryFilter, cityFilter],
  );
  return result.rows || [];
}

export async function vendorProfile(vendorId) {
  const profile = (await query(
    `SELECT id, "businessName", bio, location, categories, portfolio
     FROM "VendorProfile" WHERE id = $1 AND "verificationStatus" = 'verified' LIMIT 1`,
    [String(vendorId)],
  )).rows[0];
  if (!profile) throw httpError(404, 'Verified vendor not found');
  profile.services = (await query(
    `SELECT id, title, category, description, "priceFrom", "priceTo", currency, availability
     FROM "VendorService" WHERE "vendorId" = $1 AND status = 'published' ORDER BY title`,
    [profile.id],
  )).rows;
  return profile;
}

export async function saveVendorProfile(req, body = {}) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to create a vendor profile');
  const businessName = text(body.businessName, 'Business name', 160, true);
  const bio = text(body.bio, 'Biography', 4000);
  const location = text(body.location, 'Location', 160);
  const categories = list(body.categories, 20, 80);
  const portfolio = list(body.portfolio, 30, 500);
  if (portfolio.some((url) => !/^https:\/\//i.test(url))) {
    throw httpError(400, 'Portfolio items must use HTTPS URLs');
  }
  const result = await query(
    `INSERT INTO "VendorProfile" (id, "userId", "businessName", bio, location, categories, portfolio)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)
     ON CONFLICT ("userId") DO UPDATE SET "businessName"=EXCLUDED."businessName", bio=EXCLUDED.bio,
       location=EXCLUDED.location, categories=EXCLUDED.categories, portfolio=EXCLUDED.portfolio,
       "verificationStatus"='pending', "verifiedAt"=NULL, "verifiedBy"=NULL, "updatedAt"=NOW()
     RETURNING id, "businessName", bio, location, categories, portfolio, "verificationStatus"`,
    [createId(), userId, businessName, bio, location, JSON.stringify(categories), JSON.stringify(portfolio)],
  );
  return { profile: result.rows[0] };
}

export async function saveVendorService(req, body = {}) {
  const profile = await ownedVendor(req);
  const serviceId = body.id ? String(body.id) : createId();
  const title = text(body.title, 'Service title', 160, true);
  const category = text(body.category, 'Service category', 80, true);
  const description = text(body.description, 'Service description', 4000);
  const priceFrom = money(body.priceFrom, 'Starting price');
  const priceTo = money(body.priceTo, 'Maximum price');
  if (priceFrom != null && priceTo != null && priceTo < priceFrom) throw httpError(400, 'Maximum price cannot be below starting price');
  const currency = String(body.currency || 'NGN').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw httpError(400, 'Currency must be a three-letter code');
  const availability = text(body.availability, 'Availability', 1000);
  const status = body.status === 'published' ? 'published' : body.status === 'paused' ? 'paused' : 'draft';
  const saved = await query(
    `INSERT INTO "VendorService" (id, "vendorId", title, category, description, "priceFrom", "priceTo", currency, availability, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, category=EXCLUDED.category, description=EXCLUDED.description,
       "priceFrom"=EXCLUDED."priceFrom", "priceTo"=EXCLUDED."priceTo", currency=EXCLUDED.currency,
       availability=EXCLUDED.availability, status=EXCLUDED.status, "updatedAt"=NOW()
     WHERE "VendorService"."vendorId" = EXCLUDED."vendorId"
     RETURNING id, title, category, description, "priceFrom", "priceTo", currency, availability, status`,
    [serviceId, profile.id, title, category, description, priceFrom, priceTo, currency, availability, status],
  );
  if (!saved.rows[0]) throw httpError(404, 'Vendor service not found');
  return { service: saved.rows[0] };
}

export async function requestVendorQuote(req, eventId, body = {}) {
  const { event } = await assertManager(req, eventId);
  const userId = userIdOf(req);
  const serviceId = String(body.serviceId || '');
  const message = text(body.message, 'Request message', 2000, true);
  if (message.length < 5) throw httpError(400, 'Request message must contain at least 5 characters');
  const service = (await query(
    `SELECT s.id, s."vendorId", s.currency FROM "VendorService" s
     JOIN "VendorProfile" v ON v.id = s."vendorId"
     WHERE s.id = $1 AND s.status = 'published' AND v."verificationStatus" = 'verified' LIMIT 1`,
    [serviceId],
  )).rows[0];
  if (!service) throw httpError(404, 'Verified vendor service not found');
  const budgetAmount = money(body.budgetAmount, 'Budget');
  const result = await query(
    `INSERT INTO "VendorQuoteRequest" (id, "eventId", "requesterUserId", "vendorId", "serviceId", message, "budgetAmount", currency)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, "eventId", "vendorId", "serviceId", message, "budgetAmount", currency, status, "createdAt"`,
    [createId(), String(event.id), userId, service.vendorId, service.id, message, budgetAmount, service.currency],
  );
  return { request: result.rows[0] };
}

export async function listVendorQuoteRequests(req) {
  const profile = await ownedVendor(req);
  const result = await query(
    `SELECT r.id, r."eventId", r."serviceId", r.message, r."budgetAmount", r.currency,
       r.status, r."quoteAmount", r.response, r."createdAt", s.title AS "serviceTitle"
     FROM "VendorQuoteRequest" r JOIN "VendorService" s ON s.id = r."serviceId"
     WHERE r."vendorId" = $1 ORDER BY r."createdAt" DESC LIMIT 100`,
    [profile.id],
  );
  return { requests: result.rows || [] };
}

export async function respondToVendorQuote(req, requestId, body = {}) {
  const profile = await ownedVendor(req);
  const status = String(body.status || '');
  if (!['proposed', 'declined'].includes(status)) throw httpError(400, 'Vendors may propose a quote or decline a request');
  const quoteAmount = status === 'proposed' ? money(body.quoteAmount, 'Quote') : null;
  if (status === 'proposed' && quoteAmount == null) throw httpError(400, 'A proposed quote must include an amount');
  const response = text(body.response, 'Response', 2000);
  const updated = await query(
    `UPDATE "VendorQuoteRequest" SET status=$3, "quoteAmount"=$4, response=$5, "updatedAt"=NOW()
     WHERE id=$1 AND "vendorId"=$2 AND status='pending'
     RETURNING id, status, "quoteAmount", response`,
    [String(requestId), profile.id, status, quoteAmount, response],
  );
  if (!updated.rows[0]) throw httpError(404, 'Pending vendor request not found');
  return { request: updated.rows[0] };
}

export async function setVendorVerification(req, vendorId, status) {
  if (!['verified', 'rejected'].includes(status)) throw httpError(400, 'Verification status is invalid');
  const result = await query(
    `UPDATE "VendorProfile" SET "verificationStatus"=$2,
       "verifiedAt"=CASE WHEN $2='verified' THEN NOW() ELSE NULL END,
       "verifiedBy"=CASE WHEN $2='verified' THEN $3::integer ELSE NULL END,
       "updatedAt"=NOW()
     WHERE id=$1 RETURNING id, "businessName", "verificationStatus"`,
    [String(vendorId), status, userIdOf(req)],
  );
  if (!result.rows[0]) throw httpError(404, 'Vendor profile not found');
  return { profile: result.rows[0] };
}
