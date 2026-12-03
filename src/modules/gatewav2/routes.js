import {eventLifecycle,eventCalendar,loadLifecycle} from './lifecycleRoute.js';
import { joinTicketWaitlist, leaveTicketWaitlist, ticketWaitlistStatus, ticketWaitlistSummary } from '../orders/waitlist.js';
import { createOfflineSnapshot, synchronizeOfflineScans } from '../orders/offlineScanner.js';
import { bookmarkAgendaSession, createAgendaSession, listAgenda, removeAgendaBookmark, updateAgendaSession } from './agenda.js';
import {
  listVerifiedVendors,
  listVendorQuoteRequests,
  requestVendorQuote,
  respondToVendorQuote,
  saveVendorProfile,
  saveVendorService,
  setVendorVerification,
  vendorProfile,
} from './vendors.js';
import {
  addSponsorshipDeliverable,
  applyForSponsorship,
  createSponsorshipPackage,
  decideSponsorshipApplication,
  listSponsorshipApplications,
  listSponsorshipPackages,
  reviewSponsorshipDeliverable,
  saveSponsorBrand,
  updateSponsorshipDeliverable,
  verifySponsorBrand,
} from './sponsorship.js';
import {
  issueAttendanceCertificate,
  listMyCertificates,
  revokeCertificate,
  saveCertificateTemplate,
  verifyCertificate,
} from './certificates.js';
import {
  createSurvey,
  listPublishedSurveys,
  submitSurvey,
  surveyReport,
  updateSurvey,
} from './surveys.js';
import {archivePulseAnnouncement,castPulsePollVote,closePulsePoll,createPulseAnnouncement,createPulsePoll,getPulse,moderatePulseQuestion,submitPulseQuestion,votePulseQuestion} from './pulse.js';
import {cancelCircleGroupOffer,createCircleGroupOffer,joinCircleGroupOffer,leaveCircleGroupOffer,listCircleGroupOffers} from './groupOffers.js';
import express from 'express';
import { optionalAuth, requireAuth, requireSuperAdmin } from '../../middleware/auth.js';
import { createRateLimit } from '../../shared/middleware/security.js';
import { query } from '../../shared/config/db.js';
import { flagEnabled } from './access.js';
import {
  collectionBySlug,
  canonicalApiBase,
  frontendBase,
  listCities,
  listCollections,
  listPublicMicrositeSlugs,
  publicEventDetail,
  searchEvents,
  micrositeHtml,
  publicMicrositeBySlug,
  shareHtml,
} from './discover.js';
import { renderCountdownGraphicSvg, renderDefaultOgPng } from './seoRules.js';
import {
  acceptCircleInvite,
  acceptPlanInvite,
  addPlanOption,
  blockUser,
  createCircle,
  createPlan,
  deleteCircle,
  deletePlan,
  exportMine,
  followSocialEntity,
  followOrganizer,
  getCircle,
  getNotificationPrefs,
  getPlan,
  inviteToCircle,
  inviteToPlan,
  leaveCircle,
  listCircles,
  listFavorites,
  listFollows,
  listPlans,
  listReviews,
  listSocialFollows,
  passportFor,
  previewCircleInvite,
  previewPlanInvite,
  publicPassport,
  redeemPerk,
  reportContent,
  revokeCircleInvite,
  revokePlanInvite,
  rsvpPlan,
  setPassportHidden,
  suggestionsFor,
  toggleFavorite,
  trackAnalytics,
  updateNotificationPrefs,
  upsertReview,
  votePlan,
} from './community.js';
import {
  deleteCircleMessage,
  getCircleChat,
  linkCircleEvent,
  markCircleChatRead,
  sendCircleMessage,
  startCircleChat,
} from './circleChat.js';
import {
  addBudgetItem,
  addMemoryPhoto,
  addPlanGuestbookEntry,
  addPlanComment,
  castPollVote,
  closePoll,
  convertPlan,
  createPoll,
  deleteBudgetItem,
  deleteMemoryPhoto,
  deletePlanGuestbookEntry,
  inboxCircleInvites,
  inviteCircleByEmail,
  invitePlanByEmail,
  moderatePlanGuestbookEntry,
  plansCircleMetrics,
  rejectCircleInvite,
  removeCircleMember,
  saveMemory,
  setCircleRole,
  transferCircle,
  transitionPlan,
  updateCircle,
  updatePlan,
} from './experience.js';
import {
  addMedia,
  announceFollowers,
  approvePerk,
  campaignReport,
  cancelSession,
  createCampaign,
  updateCampaignCommission,
  createPerk,
  generateSessions,
  guestList,
  guestsToCsv,
  invitePromoter,
  inviteStaff,
  removePromoter,
  issueComp,
  listMedia,
  listEventStories,
  listSessions,
  listStaff,
  markCommissionPaid,
  metrics,
  moderateMedia,
  moderationQueue,
  promoterDashboard,
  listPromoterPayouts,
  requestPromoterPayout,
  reviewPromoterPayout,
  recordClick,
  removeStaff,
  resolveReport,
  reviewVerification,
  setListing,
  updateEventMicrosite,
  setRefundStatus,
  submitVerification,
  suspiciousPromoters,
  verificationPolicy,
} from './organizer.js';
const router = express.Router();
const writeLimit = createRateLimit({
  windowMs: 60 * 1000,
  max: 40,
  message: 'Too many requests. Please slow down.',
});
const publicLimit = createRateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many requests. Please slow down.',
});

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      const status = Number(err?.statusCode) || 500;
      if (status >= 500) console.error('[gatewav2]', err);
      const message = status >= 500
        ? 'Something went wrong. Please try again.'
        : (err?.message || 'Request failed');
      res.status(status).json({ error: message });
    });
  };
}

router.get('/vendors', publicLimit, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ vendors: await listVerifiedVendors(req.query) });
}));
router.get('/vendors/:vendorId', publicLimit, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await vendorProfile(req.params.vendorId));
}));
router.post('/vendors/profile', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await saveVendorProfile(req, req.body || {}));
}));
router.post('/vendors/services', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await saveVendorService(req, req.body || {}));
}));
router.get('/vendors/requests/mine', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listVendorQuoteRequests(req));
}));
router.post('/events/:id/vendor-requests', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await requestVendorQuote(req, req.params.id, req.body || {}));
}));
router.post('/vendors/requests/:requestId/respond', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await respondToVendorQuote(req, req.params.requestId, req.body || {}));
}));
router.post('/admin/vendors/:vendorId/verification', writeLimit, requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await setVendorVerification(req, req.params.vendorId, String(req.body?.status || '')));
}));
router.post('/sponsors/profile', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await saveSponsorBrand(req, req.body || {}));
}));
router.post('/admin/sponsors/:brandId/verification', writeLimit, requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await verifySponsorBrand(req, req.params.brandId, String(req.body?.status || '')));
}));
router.get('/events/:id/sponsorship/packages', publicLimit, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listSponsorshipPackages(req.params.id));
}));
router.post('/events/:id/sponsorship/packages', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createSponsorshipPackage(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/sponsorship/applications', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await applyForSponsorship(req, req.params.id, req.body || {}));
}));
router.get('/events/:id/sponsorship/applications', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listSponsorshipApplications(req, req.params.id));
}));
router.post('/events/:id/sponsorship/applications/:applicationId/decision', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await decideSponsorshipApplication(req, req.params.id, req.params.applicationId, String(req.body?.status || '')));
}));
router.post('/events/:id/sponsorship/applications/:applicationId/deliverables', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addSponsorshipDeliverable(req, req.params.id, req.params.applicationId, req.body || {}));
}));
router.post('/sponsorship/deliverables/:deliverableId/submit', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateSponsorshipDeliverable(req, req.params.deliverableId, req.body || {}));
}));
router.post('/events/:id/sponsorship/deliverables/:deliverableId/review', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await reviewSponsorshipDeliverable(req, req.params.id, req.params.deliverableId, String(req.body?.status || '')));
}));
router.put('/events/:id/certificates/template', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await saveCertificateTemplate(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/certificates/issue', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await issueAttendanceCertificate(req, req.params.id));
}));
router.get('/certificates/mine', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listMyCertificates(req));
}));
router.get('/certificates/verify/:verificationId', publicLimit, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await verifyCertificate(req.params.verificationId));
}));
router.post('/events/:id/certificates/:certificateId/revoke', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await revokeCertificate(req, req.params.id, req.params.certificateId, req.body?.reason));
}));
router.get('/events/:id/surveys', publicLimit, optionalAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listPublishedSurveys(req, req.params.id));
}));
router.post('/events/:id/surveys', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createSurvey(req, req.params.id, req.body || {}));
}));
router.patch('/events/:id/surveys/:surveyId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateSurvey(req, req.params.id, req.params.surveyId, req.body || {}));
}));
router.post('/events/:id/surveys/:surveyId/responses', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await submitSurvey(req, req.params.id, req.params.surveyId, req.body || {}));
}));
router.get('/events/:id/surveys/:surveyId/report', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await surveyReport(req, req.params.id, req.params.surveyId));
}));

router.get('/flags', asyncRoute(async (_req, res) => {
  const keys = [
    'around_me',
    'organizer_os',
    'distribution',
    'experiences',
    'promoters',
    'plans',
    'passport',
    'post_event',
    'circles',
    'circles_public',
  ];
  const flags = {};
  for (const key of keys) flags[key] = await flagEnabled(key);
  res.json({ flags, pilotCity: 'jos' });
}));

router.get('/cities', publicLimit, asyncRoute(async (_req, res) => {
  res.json({ cities: await listCities(), pilot: 'jos' });
}));

router.get('/discover', publicLimit, asyncRoute(async (req, res) => {
  if (!(await flagEnabled('around_me'))) return res.status(404).json({ error: 'Discovery is disabled' });
  const result = await searchEvents(req.query || {});
  res.json(result);
}));

router.get('/collections', publicLimit, asyncRoute(async (_req, res) => {
  res.json({ collections: await listCollections() });
}));

router.get('/collections/:slug', publicLimit, asyncRoute(async (req, res) => {
  const collection = await collectionBySlug(req.params.slug);
  if (!collection) return res.status(404).json({ error: 'Collection not found' });
  res.json(collection);
}));

router.get('/events/:id/calendar.ics',publicLimit,asyncRoute(eventCalendar));
router.get('/events/:id/lifecycle',publicLimit,asyncRoute(eventLifecycle));
router.get('/events/:id/countdown.svg', publicLimit, asyncRoute(async (req, res) => {
  const result = await loadLifecycle(req.params.id);
  if (!result) return res.status(404).type('text').send('Event not found');
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=30')
    .set('X-Content-Type-Options', 'nosniff')
    .type('image/svg+xml')
    .send(renderCountdownGraphicSvg(result.event, result.data));
}));

router.get('/events/:id/public', publicLimit, asyncRoute(async (req, res) => {
  const event = await publicEventDetail(req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found' });
  res.json(event);
}));

router.get('/events/:id/pulse', publicLimit, optionalAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await getPulse(req, req.params.id));
}));
router.post('/events/:id/pulse/announcements', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createPulseAnnouncement(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/pulse/questions', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await submitPulseQuestion(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/pulse/polls', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createPulsePoll(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/pulse/polls/:pollId/vote', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await castPulsePollVote(req, req.params.id, req.params.pollId, String(req.body?.optionId || '')));
}));
router.post('/events/:id/pulse/polls/:pollId/close', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await closePulsePoll(req, req.params.id, req.params.pollId));
}));
router.post('/events/:id/pulse/questions/:questionId/vote', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await votePulseQuestion(req, req.params.id, req.params.questionId, true));
}));
router.delete('/events/:id/pulse/questions/:questionId/vote', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await votePulseQuestion(req, req.params.id, req.params.questionId, false));
}));
router.post('/events/:id/pulse/questions/:questionId/moderation', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await moderatePulseQuestion(req, req.params.id, req.params.questionId, String(req.body?.status || '')));
}));
router.post('/events/:id/pulse/announcements/:announcementId/archive', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await archivePulseAnnouncement(req, req.params.id, req.params.announcementId));
}));

router.get('/og-default.png', publicLimit, (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('image/png').send(renderDefaultOgPng());
});
function requestOrigin(req) {
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return canonicalApiBase();
  const proto = /^localhost\b|^127\.0\.0\.1\b/i.test(host) ? (req.protocol || 'http') : 'https';
  return `${proto}://${host}`;
}
router.get('/events/:id/share', publicLimit, asyncRoute(async (req, res) => {
  const event = await publicEventDetail(req.params.id, { includePast: true });
  if (!event) return res.status(404).type('html').send('<p>Event not found</p>');
  // Preview crawlers need metadata; people should go straight to the event.
  // Use HTTP redirection so this also works when inline scripts are blocked.
  res.vary('User-Agent');
  res.set('Cache-Control', 'no-store');
  const previewCrawler = /facebookexternalhit|Facebot|WhatsApp|Twitterbot|LinkedInBot|Slackbot|Discordbot|TelegramBot|Pinterestbot|Googlebot|bingbot|Applebot/i.test(req.get('User-Agent') || '');
  if (!previewCrawler) {
    const base = frontendBase();
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    return res.redirect(302, base + '/#/event/' + encodeURIComponent(event.id) + query + (query ? '&' : '?') + 'gw_open_app=1');
  }
  res.type('html').send(shareHtml(event));
}));
router.get('/microsites/:slug', publicLimit, asyncRoute(async (req, res) => {
  const result = await publicMicrositeBySlug(req.params.slug);
  if (!result) return res.status(404).json({ error: 'Microsite not found' });
  res.set('Cache-Control', 'no-store').json(result);
}));
router.get('/microsites/:slug/page', publicLimit, asyncRoute(async (req, res) => {
  const result = await publicMicrositeBySlug(req.params.slug);
  if (!result) return res.status(404).type('html').send('<h1>Event page not found</h1>');
  const canonical = `${canonicalApiBase()}/api/gatewav2/microsites/${encodeURIComponent(result.microsite.slug)}/page`;
  res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=300');
  res.type('html').send(micrositeHtml(result, canonical));
}));
router.put('/events/:id/microsite', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateEventMicrosite(req, req.params.id, req.body || {}));
}));

router.get('/events/:id/sessions', publicLimit, asyncRoute(async (req, res) => {
  res.json({ sessions: await listSessions(req.params.id), timezoneNote: 'Times are stored in UTC and labeled in the event timezone. Nigeria (Africa/Lagos) does not observe DST.' });
}));
router.get('/events/:id/agenda', publicLimit, optionalAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listAgenda(req, req.params.id));
}));
router.post('/events/:id/agenda', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createAgendaSession(req, req.params.id, req.body || {}));
}));
router.patch('/events/:id/agenda/:sessionId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateAgendaSession(req, req.params.id, req.params.sessionId, req.body || {}));
}));
router.post('/agenda/:sessionId/bookmark', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await bookmarkAgendaSession(req, req.params.sessionId));
}));
router.delete('/agenda/:sessionId/bookmark', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await removeAgendaBookmark(req, req.params.sessionId));
}));

router.get('/events/:id/reviews', publicLimit, asyncRoute(async (req, res) => {
  res.json(await listReviews(req.params.id));
}));

router.get('/events/:id/media', publicLimit, asyncRoute(async (req, res) => {
  res.json({ photos: await listMedia(req.params.id) });
}));
router.get('/events/:id/stories', publicLimit, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ stories: await listEventStories(req.params.id) });
}));
router.post('/ticket-waitlist/:ticketTypeId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await joinTicketWaitlist(req, req.params.ticketTypeId));
}));
router.delete('/ticket-waitlist/:ticketTypeId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await leaveTicketWaitlist(req, req.params.ticketTypeId));
}));
router.get('/ticket-waitlist/:ticketTypeId', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await ticketWaitlistStatus(req, req.params.ticketTypeId));
}));
router.get('/events/:id/ticket-waitlist', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ waitlist: await ticketWaitlistSummary(req, req.params.id) });
}));
router.get('/offline/events/:id/snapshot', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await createOfflineSnapshot(req, req.params.id));
}));
router.post('/offline/events/:id/sync', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await synchronizeOfflineScans(req, req.params.id, req.body || {}));
}));

router.get('/verification-policy', (_req, res) => {
  res.json(verificationPolicy());
});

router.get('/sitemap.xml', publicLimit, asyncRoute(async (_req, res) => {
  const base = canonicalApiBase();
  const events = [];
  let page = 1;
  let total = 0;
  do {
    const result = await searchEvents({ page, pageSize: 100 });
    events.push(...result.events);
    total = result.total;
    page += 1;
    if (!result.events.length) break;
  } while (events.length < total);
  const microsites = await listPublicMicrositeSlugs();
  const urls = [
    ...events.map((event) => `${base}/api/gatewav2/events/${encodeURIComponent(event.id)}/share`),
    ...microsites.map((slug) => `${base}/api/gatewav2/microsites/${encodeURIComponent(slug)}/page`),
  ];
  const xmlEscape = (value) => String(value).replace(/[&<>"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  })[character]);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((loc) => `  <url><loc>${xmlEscape(loc)}</loc></url>`)
    .join('\n')}\n</urlset>`;
  res.type('application/xml').send(xml);
}));

router.get('/invites/plan/:token', publicLimit, asyncRoute(async (req, res) => {
  res.json(await previewPlanInvite(req.params.token));
}));

router.get('/invites/circle/:token', publicLimit, asyncRoute(async (req, res) => {
  res.json(await previewCircleInvite(req.params.token));
}));

router.post('/analytics', publicLimit, optionalAuth, asyncRoute(async (req, res) => {
  res.json(await trackAnalytics(req, req.body || {}));
}));
router.get('/analytics/circles-plans', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await plansCircleMetrics(req));
}));

router.post('/promoters/click', publicLimit, asyncRoute(async (req, res) => {
  const shareCode = String(req.body?.shareCode || '').trim();
  if (!shareCode) return res.status(400).json({ error: 'shareCode is required' });
  res.json(await recordClick(shareCode, req.body?.anonId));
}));

router.post('/favorites/:eventId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await toggleFavorite(req, req.params.eventId, true));
}));
router.delete('/favorites/:eventId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await toggleFavorite(req, req.params.eventId, false));
}));
router.get('/favorites/:eventId/status',requireAuth,asyncRoute(async(req,res)=>{
 const saved=(await query('SELECT 1 FROM "Favorite" WHERE "userId"=$1 AND "eventId"::text=$2',[req.userId,String(req.params.eventId)])).rows.length>0;
 res.set('Cache-Control','no-store').json({saved});
}));
router.get('/favorites', requireAuth, asyncRoute(async (req, res) => {
  res.json({ events: await listFavorites(req) });
}));

router.post('/follows', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await followOrganizer(req, req.body || {}, true));
}));
router.delete('/follows', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await followOrganizer(req, req.body || {}, false));
}));
router.get('/follows', requireAuth, asyncRoute(async (req, res) => {
  res.json({ follows: await listFollows(req) });
}));
router.post('/social-follows', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await followSocialEntity(req, req.body || {}, true));
}));
router.delete('/social-follows', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await followSocialEntity(req, req.body || {}, false));
}));
router.get('/social-follows', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ follows: await listSocialFollows(req) });
}));
router.get('/suggestions', requireAuth, asyncRoute(async (req, res) => {
  res.json(await suggestionsFor(req));
}));

router.get('/notifications', requireAuth, asyncRoute(async (req, res) => {
  res.json(await getNotificationPrefs(req));
}));
router.patch('/notifications', requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateNotificationPrefs(req, req.body || {}));
}));

router.get('/plans', requireAuth, asyncRoute(async (req, res) => {
  res.json({ plans: await listPlans(req) });
}));
router.post('/plans', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createPlan(req, req.body || {}));
}));
router.get('/plans/:id', requireAuth, asyncRoute(async (req, res) => {
  res.json(await getPlan(req, req.params.id));
}));
router.delete('/plans/:id', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deletePlan(req, req.params.id));
}));
router.post('/plans/:id/options', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addPlanOption(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/votes/:optionId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await votePlan(req, req.params.id, req.params.optionId, String(req.body?.choice || '')));
}));
router.post('/plans/:id/rsvp', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await rsvpPlan(req, req.params.id, String(req.body?.rsvp || ''), req.body?.sharePayment));
}));
router.patch('/plans/:id', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updatePlan(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/transition', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await transitionPlan(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/convert', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await convertPlan(req, req.params.id));
}));
router.post('/plans/:id/polls', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createPoll(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/polls/:pollId/vote', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await castPollVote(req, req.params.id, req.params.pollId, String(req.body?.optionId || '')));
}));
router.post('/plans/:id/polls/:pollId/close', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await closePoll(req, req.params.id, req.params.pollId));
}));
router.post('/plans/:id/budget', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addBudgetItem(req, req.params.id, req.body || {}));
}));
router.delete('/plans/:id/budget/:itemId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deleteBudgetItem(req, req.params.id, req.params.itemId));
}));
router.post('/plans/:id/comments', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addPlanComment(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/memories', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await saveMemory(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/guestbook', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addPlanGuestbookEntry(req, req.params.id, req.body || {}));
}));
router.post('/plans/:id/guestbook/:entryId/moderation', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await moderatePlanGuestbookEntry(req, req.params.id, req.params.entryId, req.body?.status));
}));
router.delete('/plans/:id/guestbook/:entryId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deletePlanGuestbookEntry(req, req.params.id, req.params.entryId));
}));
router.post('/plans/:id/memories/:memoryId/media', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addMemoryPhoto(req, req.params.id, req.params.memoryId, req.body?.imageUrl));
}));
router.delete('/plans/:id/memories/:memoryId/media/:mediaId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deleteMemoryPhoto(req, req.params.id, req.params.memoryId, req.params.mediaId));
}));
router.post('/plans/:id/invites/email', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await invitePlanByEmail(req, req.params.id, req.body?.email));
}));
router.post('/plans/:id/invites', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await inviteToPlan(req, req.params.id));
}));
router.post('/plans/:id/invites/:token/revoke', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await revokePlanInvite(req, req.params.id, req.params.token));
}));
router.post('/invites/plan/:token/accept', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await acceptPlanInvite(req, req.params.token));
}));

router.get('/circles', requireAuth, asyncRoute(async (req, res) => {
  res.json({ circles: await listCircles(req) });
}));
router.post('/circles', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createCircle(req, req.body || {}));
}));
router.get('/circles/:id/chat', requireAuth, asyncRoute(async (req, res) => {
  res.json(await getCircleChat(req, req.params.id));
}));
router.post('/circles/:id/chat', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await startCircleChat(req, req.params.id));
}));
router.post('/circles/:id/chat/messages', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await sendCircleMessage(req, req.params.id, req.body || {}));
}));
router.post('/circles/:id/chat/read', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await markCircleChatRead(req, req.params.id, req.body?.lastCreatedAt));
}));
router.delete('/circles/:id/chat/messages/:messageId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deleteCircleMessage(req, req.params.id, req.params.messageId));
}));
router.post('/circles/:id/event', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await linkCircleEvent(req, req.params.id, req.body?.eventId));
}));
router.get('/circles/:id/group-offers', requireAuth, asyncRoute(async (req, res) => {
  res.json(await listCircleGroupOffers(req, req.params.id));
}));
router.post('/circles/:id/group-offers', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createCircleGroupOffer(req, req.params.id, req.body || {}));
}));
router.post('/circles/:id/group-offers/:offerId/join', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await joinCircleGroupOffer(req, req.params.id, req.params.offerId));
}));
router.post('/circles/:id/group-offers/:offerId/leave', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await leaveCircleGroupOffer(req, req.params.id, req.params.offerId));
}));
router.post('/circles/:id/group-offers/:offerId/cancel', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await cancelCircleGroupOffer(req, req.params.id, req.params.offerId));
}));
router.get('/circles/:id', requireAuth, asyncRoute(async (req, res) => {
  res.json(await getCircle(req, req.params.id));
}));
router.delete('/circles/:id', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await deleteCircle(req, req.params.id));
}));
router.post('/circles/:id/invites', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await inviteToCircle(req, req.params.id));
}));
router.post('/circles/:id/invites/:token/revoke', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await revokeCircleInvite(req, req.params.id, req.params.token));
}));
router.post('/circles/:id/leave', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await leaveCircle(req, req.params.id));
}));
router.get('/circles/invites/inbox', requireAuth, asyncRoute(async (req, res) => {
  res.json({ invites: await inboxCircleInvites(req) });
}));
router.patch('/circles/:id', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateCircle(req, req.params.id, req.body || {}));
}));
router.post('/circles/:id/members/:userId/role', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await setCircleRole(req, req.params.id, req.params.userId, req.body?.role));
}));
router.post('/circles/:id/transfer', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await transferCircle(req, req.params.id, req.body?.userId));
}));
router.post('/circles/:id/members/:userId/remove', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await removeCircleMember(req, req.params.id, req.params.userId));
}));
router.post('/circles/:id/invites/email', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await inviteCircleByEmail(req, req.params.id, req.body?.email));
}));
router.post('/invites/circle/:token/reject', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await rejectCircleInvite(req, req.params.token));
}));
router.post('/invites/circle/:token/accept', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await acceptCircleInvite(req, req.params.token, req.body?.adultConfirmed === true));
}));
router.post('/blocks', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await blockUser(req, req.body?.userId));
}));
router.post('/reports', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await reportContent(req, req.body || {}));
}));

router.get('/passport', requireAuth, asyncRoute(async (req, res) => {
  res.json(await passportFor(req));
}));
router.patch('/passport', requireAuth, asyncRoute(async (req, res) => {
  res.json(await setPassportHidden(req, req.body?.hidden !== false));
}));
router.get('/passport/:userId/summary', asyncRoute(async (req, res) => {
  res.json(await publicPassport(Number(req.params.userId)));
}));
router.post('/perks/:id/redeem', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await redeemPerk(req, req.params.id));
}));
router.get('/me/export', requireAuth, asyncRoute(async (req, res) => {
  res.json(await exportMine(req));
}));

router.post('/events/:id/reviews', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await upsertReview(req, req.params.id, req.body || {}));
}));

router.post('/events/:id/sessions/generate', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await generateSessions(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/sessions/:sessionId/cancel', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await cancelSession(req, req.params.id, req.params.sessionId, req.body?.reason));
}));
router.post('/events/:id/listing', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await setListing(req, req.params.id, String(req.body?.status || '')));
}));
router.get('/events/:id/staff', requireAuth, asyncRoute(async (req, res) => {
  res.json({ staff: await listStaff(req, req.params.id) });
}));
router.post('/events/:id/staff', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json({ staff: await inviteStaff(req, req.params.id, req.body || {}) });
}));
router.delete('/events/:id/staff/:userId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await removeStaff(req, req.params.id, req.params.userId));
}));
router.get('/events/:id/guests', requireAuth, asyncRoute(async (req, res) => {
  const guests = await guestList(req, req.params.id);
  if (String(req.query.format || '') === 'csv') {
    res.type('text/csv').send(guestsToCsv(guests));
    return;
  }
  res.json({ guests });
}));
router.post('/events/:id/comps', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await issueComp(req, req.params.id, req.body || {}));
}));
router.post('/orders/:id/refund-status', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await setRefundStatus(req, req.params.id, req.body || {}));
}));
router.post('/events/:id/campaigns', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createCampaign(req, req.params.id, req.body || {}));
}));
router.patch('/campaigns/:id', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await updateCampaignCommission(req, req.params.id, req.body || {}));
}));
router.get('/events/:id/campaigns', requireAuth, asyncRoute(async (req, res) => {
  res.json({ campaigns: await campaignReport(req, req.params.id) });
}));
router.post('/campaigns/:id/promoters', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await invitePromoter(req, req.params.id, req.body || {}));
}));
router.delete('/campaigns/:id/promoters/:memberId', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await removePromoter(req, req.params.id, req.params.memberId));
}));
router.get('/promoters/me', requireAuth, asyncRoute(async (req, res) => {
  res.json(await promoterDashboard(req));
}));
router.post('/promoters/payouts', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await requestPromoterPayout(req, req.body?.shareCode));
}));
router.get('/events/:id/promoter-payouts', requireAuth, asyncRoute(async (req, res) => {
  res.json({ payouts: await listPromoterPayouts(req, req.params.id) });
}));
router.post('/promoter-payouts/:id/review', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await reviewPromoterPayout(req, req.params.id, String(req.body?.decision || '')));
}));
router.post('/events/:id/media', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await addMedia(req, req.params.id, req.body || {}));
}));
router.post('/media/:id/moderate', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await moderateMedia(req, req.params.id, req.body?.status));
}));
router.post('/events/:id/announce', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.json(await announceFollowers(req, req.params.id, req.body || {}));
}));
router.post('/perks', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await createPerk(req, req.body || {}));
}));
router.post('/verification', writeLimit, requireAuth, asyncRoute(async (req, res) => {
  res.status(201).json(await submitVerification(req, req.body || {}));
}));

router.get('/admin/moderation', requireAuth, requireSuperAdmin, asyncRoute(async (_req, res) => {
  res.json(await moderationQueue());
}));
router.post('/admin/reports/:id', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await resolveReport(req, req.params.id, req.body?.status));
}));
router.post('/admin/verification/:id', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await reviewVerification(req, req.params.id, req.body || {}));
}));
router.post('/admin/perks/:id', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await approvePerk(req, req.params.id, req.body?.approved !== false));
}));
router.post('/admin/commissions/:id/paid', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  res.json(await markCommissionPaid(req, req.params.id));
}));
router.get('/admin/promoters/suspicious', requireAuth, requireSuperAdmin, asyncRoute(async (_req, res) => {
  res.json({ spikes: await suspiciousPromoters() });
}));
router.get('/admin/metrics', requireAuth, requireSuperAdmin, asyncRoute(async (_req, res) => {
  res.json(await metrics());
}));
router.post('/admin/collections/:slug/events', requireAuth, requireSuperAdmin, asyncRoute(async (req, res) => {
  const collection = await query(`SELECT id FROM "CuratedCollection" WHERE slug = $1`, [req.params.slug]);
  if (!collection.rows?.length) return res.status(404).json({ error: 'Collection not found' });
  const eventId = String(req.body?.eventId || '');
  if (!eventId) return res.status(400).json({ error: 'eventId is required' });
  const { createId } = await import('../../shared/config/db.js');
  await query(
    `INSERT INTO "CollectionEvent" (id, "collectionId", "eventId", "sortOrder")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ("collectionId", "eventId") DO UPDATE SET "sortOrder" = EXCLUDED."sortOrder"`,
    [createId(), collection.rows[0].id, eventId, Number(req.body?.sortOrder) || 0],
  );
  res.json(await collectionBySlug(req.params.slug));
}));

router.get('/staff/can-scan/:eventId', requireAuth, asyncRoute(async (req, res) => {
  const { eventRole } = await import('./access.js');
  const access = await eventRole(req, req.params.eventId);
  res.json({
    allowed: ['superadmin', 'owner', 'manager', 'checkin'].includes(access.role),
    role: access.role,
  });
}));

export default router;
