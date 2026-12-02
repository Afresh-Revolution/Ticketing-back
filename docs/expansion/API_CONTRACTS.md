# API contracts

## Implemented on 2 December 2026

WAVI: `GET /api/wavi/status`; authenticated `POST /api/wavi/chat`, `DELETE /api/wavi/history`, `GET /api/wavi/usage`; superadmin `GET /api/wavi/admin/usage`. Chat accepts message (1–1500 characters), requestId and conversationId (16–80 alphanumeric/hyphen/underscore characters). Reusing a requestId with different content returns 409. Disabled/unavailable provider returns 503. Budget/concurrency exhaustion returns 429. Returned event cards come only from current authoritative public discovery records.

Notifications: authenticated `GET/PUT /api/notifications/preferences`, `GET/PUT/DELETE /api/notifications/events/:eventId`, `GET /api/notifications/inbox?page=1`, `POST /api/notifications/inbox/:id/read`. Subscription body is leadMinutes (60, 1440 or 10080), pushEnabled boolean and notifyChanges boolean. Clients currently set pushEnabled=false. Inbox is owner-scoped, paged in batches of 30 and excludes deferred/hidden deliveries. See ../event-reminders.md and ../wavi-setup.md.

## Fee quote

`GET /api/orders/payment-fee?principalMinor=2000000`

Public, no-store response: `{principalMinor:2000000, feeMinor:30000, chargeMinor:2030000, policy:"ng-percentage-v2"}`. Amounts are kobo. Zero returns zero fee. Invalid, negative, fractional or excessive input returns 400. The quote is informational until initialization revalidates the canonical order.

## Initialize payment

`POST /api/orders/initialize-payment`: existing `orderId`, optional `callbackUrl`, `percent` and guest `orderAccessToken`, plus `expectedChargeMinor` (integer gross amount explicitly displayed to the buyer). Authenticated owners may use their bearer token.

New paid attempts require the reviewed total. Missing or changed totals return 409. Successful response retains `authorizationUrl`, `reference`, `amount` and adds `processingFee`, `principalAmount` (these response fields are naira). Repeated initialization reuses the same unfinished attempt. Verification/webhook contracts are unchanged and validate gross provider amount.

Payment summaries add `processingFeesPaid` in naira; `paidAmount`, `remainingAmount` and `totalAmount` continue to describe ticket principal. Manual bank transfers do not incur a Paystack processing fee.

## Lifecycle

`GET /api/gatewav2/events/:id/lifecycle`: public eligible event only. Response includes `serverNow`, `timezone`, `status`, `startsAt`, `endsAt`, `remaining`, `capacity`, `milestones` and `next`. Times are ISO UTC instants with the event's IANA timezone separately labeled. A missing next recurring session returns `schedule_pending`, with no invented countdown. Ineligible/private/unpublished IDs return 404.

Status values: coming_soon, tickets_available, almost_sold_out, sold_out, sales_opening_soon, sales_closed, starting_soon, live, completed, cancelled, postponed, schedule_pending. Almost-sold-out means remaining canonical capacity is at most 10%; it is not an artificial marketing timer.

`GET /api/gatewav2/events/:id/calendar.ics` uses the same public-event eligibility and confirmed times. Returns an ICS attachment; 409 when no confirmed start is available. Calendar export does not subscribe a user to messages.

`GET /api/gatewav2/favorites/:eventId/status` requires a bearer token and returns only `{saved:boolean}` for the current user. Existing POST/DELETE favorite endpoints remain authoritative; saving is idempotent and public eligibility is enforced. No new watchlist table or automatic marketing consent is introduced.
