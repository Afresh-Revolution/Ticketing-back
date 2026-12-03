import { createId, query } from '../../shared/config/db.js';
import { assertManager, httpError, userIdOf } from './access.js';
import { publicEventDetail } from './discover.js';

function bounded(value, label, max, required = false) {
  const result = String(value ?? '').trim();
  if ((required && result.length < 2) || result.length > max) throw httpError(400, `${label} is invalid`);
  return result;
}

function amount(value, label) {
  const result = Number(value);
  if (!Number.isFinite(result) || result <= 0 || result > 1_000_000_000_000) {
    throw httpError(400, `${label} must be a positive amount`);
  }
  return Math.round(result * 100) / 100;
}

async function ownedBrand(req) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to manage a sponsor profile');
  const brand = (await query(`SELECT * FROM "SponsorBrand" WHERE "ownerUserId"=$1 LIMIT 1`, [userId])).rows[0];
  if (!brand) throw httpError(404, 'Create a sponsor profile first');
  return brand;
}

export async function saveSponsorBrand(req, body = {}) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to create a sponsor profile');
  const name = bounded(body.name, 'Brand name', 160, true);
  const description = bounded(body.description, 'Brand description', 4000);
  const category = bounded(body.category, 'Brand category', 100);
  const website = bounded(body.website, 'Website', 500);
  if (website && !/^https:\/\//i.test(website)) throw httpError(400, 'Brand website must use HTTPS');
  const brand = await query(
    `INSERT INTO "SponsorBrand" (id, "ownerUserId", name, description, category, website)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT ("ownerUserId") DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description,
       category=EXCLUDED.category, website=EXCLUDED.website, status='pending', "updatedAt"=NOW()
     RETURNING id, name, description, category, website, status`,
    [createId(), userId, name, description, category, website],
  );
  return { brand: brand.rows[0] };
}

export async function verifySponsorBrand(req, brandId, status) {
  if (!['verified', 'rejected'].includes(status)) throw httpError(400, 'Brand verification status is invalid');
  const updated = await query(
    `UPDATE "SponsorBrand" SET status=$2, "updatedAt"=NOW()
     WHERE id=$1 RETURNING id, name, status`,
    [String(brandId), status],
  );
  if (!updated.rows[0]) throw httpError(404, 'Sponsor brand not found');
  return { brand: updated.rows[0] };
}

export async function createSponsorshipPackage(req, eventId, body = {}) {
  await assertManager(req, eventId);
  const title = bounded(body.title, 'Package title', 160, true);
  const description = bounded(body.description, 'Package description', 4000);
  const benefits = body.benefits == null ? [] : body.benefits;
  if (!Array.isArray(benefits) || benefits.length > 30) throw httpError(400, 'Package benefits are invalid');
  const safeBenefits = benefits.map((item) => bounded(item, 'Benefit', 200, true));
  const currency = String(body.currency || 'NGN').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw httpError(400, 'Currency must be a three-letter code');
  const result = await query(
    `INSERT INTO "EventSponsorshipPackage" (id, "eventId", title, description, benefits, amount, currency, "createdBy")
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
     RETURNING id, "eventId", title, description, benefits, amount, currency, status`,
    [createId(), String(eventId), title, description, JSON.stringify(safeBenefits), amount(body.amount, 'Package amount'), currency, userIdOf(req)],
  );
  return { package: result.rows[0] };
}

export async function listSponsorshipPackages(eventId) {
  if (!(await publicEventDetail(eventId))) throw httpError(404, 'Event not found');
  const result = await query(
    `SELECT id, "eventId", title, description, benefits, amount, currency
     FROM "EventSponsorshipPackage" WHERE "eventId"=$1 AND status='active'
     ORDER BY amount, title`,
    [String(eventId)],
  );
  return { packages: result.rows || [] };
}

export async function applyForSponsorship(req, eventId, body = {}) {
  const brand = await ownedBrand(req);
  if (brand.status !== 'verified') throw httpError(403, 'Sponsor profile must be verified before applying');
  if (!(await publicEventDetail(eventId))) throw httpError(404, 'Event not found');
  const packageId = String(body.packageId || '');
  const proposal = bounded(body.proposal, 'Proposal', 3000, true);
  if (proposal.length < 5) throw httpError(400, 'Proposal must contain at least 5 characters');
  const eventPackage = (await query(
    `SELECT id FROM "EventSponsorshipPackage" WHERE id=$1 AND "eventId"=$2 AND status='active' LIMIT 1`,
    [packageId, String(eventId)],
  )).rows[0];
  if (!eventPackage) throw httpError(404, 'Active sponsorship package not found');
  const inserted = await query(
    `INSERT INTO "EventSponsorshipApplication" (id, "eventId", "packageId", "brandId", proposal)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT ("packageId", "brandId") DO NOTHING
     RETURNING id, status`,
    [createId(), String(eventId), packageId, brand.id, proposal],
  );
  if (inserted.rows[0]) return { application: inserted.rows[0] };
  const existing = (await query(
    `SELECT id, status FROM "EventSponsorshipApplication" WHERE "packageId"=$1 AND "brandId"=$2`,
    [packageId, brand.id],
  )).rows[0];
  return { application: existing, replayed: true };
}

export async function listSponsorshipApplications(req, eventId) {
  await assertManager(req, eventId);
  const result = await query(
    `SELECT a.id, a.proposal, a.status, a."createdAt", b.name AS "brandName", b.category AS "brandCategory",
       p.title AS "packageTitle", p.amount, p.currency
     FROM "EventSponsorshipApplication" a
     JOIN "SponsorBrand" b ON b.id=a."brandId"
     JOIN "EventSponsorshipPackage" p ON p.id=a."packageId"
     WHERE a."eventId"=$1 ORDER BY a."createdAt" DESC LIMIT 100`,
    [String(eventId)],
  );
  return { applications: result.rows || [] };
}

export async function decideSponsorshipApplication(req, eventId, applicationId, status) {
  await assertManager(req, eventId);
  if (!['approved', 'rejected'].includes(status)) throw httpError(400, 'Choose approved or rejected');
  const result = await query(
    `UPDATE "EventSponsorshipApplication" SET status=$3, "updatedAt"=NOW()
     WHERE id=$1 AND "eventId"=$2 AND status='pending'
     RETURNING id, status`,
    [String(applicationId), String(eventId), status],
  );
  if (!result.rows[0]) throw httpError(404, 'Pending sponsorship application not found');
  return { application: result.rows[0] };
}

export async function addSponsorshipDeliverable(req, eventId, applicationId, body = {}) {
  await assertManager(req, eventId);
  const application = (await query(
    `SELECT id FROM "EventSponsorshipApplication" WHERE id=$1 AND "eventId"=$2 AND status='approved'`,
    [String(applicationId), String(eventId)],
  )).rows[0];
  if (!application) throw httpError(404, 'Approved sponsorship application not found');
  const description = bounded(body.description, 'Deliverable', 1000, true);
  const dueAt = body.dueAt ? new Date(body.dueAt) : null;
  if (dueAt && !Number.isFinite(dueAt.getTime())) throw httpError(400, 'Deliverable due date is invalid');
  const result = await query(
    `INSERT INTO "EventSponsorshipDeliverable" (id, "applicationId", description, "dueAt")
     VALUES ($1,$2,$3,$4) RETURNING id, description, "dueAt", status`,
    [createId(), applicationId, description, dueAt?.toISOString() || null],
  );
  return { deliverable: result.rows[0] };
}

export async function updateSponsorshipDeliverable(req, deliverableId, body = {}) {
  const brand = await ownedBrand(req);
  const description = body.description == null ? null : bounded(body.description, 'Evidence note', 2000);
  const evidenceUrl = body.evidenceUrl == null ? null : bounded(body.evidenceUrl, 'Evidence URL', 500);
  if (evidenceUrl && !/^https:\/\//i.test(evidenceUrl)) throw httpError(400, 'Evidence URL must use HTTPS');
  const updated = await query(
    `UPDATE "EventSponsorshipDeliverable" d SET status='submitted',
       "evidenceUrl"=COALESCE($3,d."evidenceUrl"), note=COALESCE($4,d.note), "updatedAt"=NOW()
     FROM "EventSponsorshipApplication" a
     WHERE d.id=$1 AND d."applicationId"=a.id AND a."brandId"=$2 AND a.status='approved'
       AND d.status IN ('planned','rejected')
     RETURNING d.id, d.status`,
    [String(deliverableId), brand.id, evidenceUrl, description],
  );
  if (!updated.rows[0]) throw httpError(404, 'Deliverable is not available for submission');
  return { deliverable: updated.rows[0] };
}

export async function reviewSponsorshipDeliverable(req, eventId, deliverableId, status) {
  await assertManager(req, eventId);
  if (!['accepted', 'rejected'].includes(status)) throw httpError(400, 'Choose accepted or rejected');
  const result = await query(
    `UPDATE "EventSponsorshipDeliverable" d SET status=$3, "updatedAt"=NOW()
     FROM "EventSponsorshipApplication" a
     WHERE d.id=$1 AND d."applicationId"=a.id AND a."eventId"=$2 AND d.status='submitted'
     RETURNING d.id, d.status`,
    [String(deliverableId), String(eventId), status],
  );
  if (!result.rows[0]) throw httpError(404, 'Submitted deliverable not found');
  return { deliverable: result.rows[0] };
}
