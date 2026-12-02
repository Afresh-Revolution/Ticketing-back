# Event reminders and notification inbox

Web and mobile event detail pages let signed-in attendees choose one hour, one day or one week before a confirmed event, plus schedule-change/cancellation updates. Delivery currently defaults to the Gatewav in-app inbox. Account/Profile → Notifications provides unread/read state, paging, refresh, opt-out and optional 22:00–08:00 Africa/Lagos quiet hours.

The backend preferences API also accepts validated IANA timezones and hour boundaries. Existing announcement/marketing consent is preserved. A reminder subscription is separate from saving an event.

## Backend setup

- Apply migration 033 with `node scripts/run-feature-migrations.mjs` before restarting the backend.
- `EVENT_REMINDERS_ENABLED=true` enables the scheduled worker. `GATEWAV_DISABLE_WORKERS=1` disables all background workers for tests.
- The worker checks due subscriptions every minute, in bounded batches. Delivery can be delayed by the queue; this is not a real-time guarantee.
- New deliveries have a unique reminder/kind/version key. Schedule changes expire unread old-start reminders. Quiet hours defer delivery, and reminders deferred beyond the event start are omitted.
- Subscription deletion suppresses pending deliveries. Users may only read or mark their own inbox records.
- Push delivery support is present in the backend for explicit `pushEnabled` subscriptions and registered account devices, with leases and bounded retries. The current client controls create **in-app-only** subscriptions. Device permission/registration UI, provider receipt reconciliation and live push acceptance remain pending; do not describe this as a completed push rollout.
- Email, WhatsApp, price/availability, early-bird, quiz, album and other expansion triggers are not yet wired to this inbox.

## Routes

All routes below require authentication:

- `GET/PUT /api/notifications/preferences`
- `GET/PUT/DELETE /api/notifications/events/:eventId`
- `GET /api/notifications/inbox?page=1`
- `POST /api/notifications/inbox/:id/read`

PUT subscription body: `{ "leadMinutes": 1440, "pushEnabled": false, "notifyChanges": true }`.

## Validation

`node --test src/modules/notifications/reminderRules.test.js` checks quiet hours, DST, schedule/cancellation decisions and input validation.

`node scripts/feature-reminders-integration.mjs` checks actual PostgreSQL subscription upserts, reminder deduplication, schedule-change expiry, inbox ownership/read state and unsubscribe. It processes only its test subscription, sends no external notifications and rolls back all fixtures.
