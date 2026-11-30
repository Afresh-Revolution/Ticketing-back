# Gatewav feature implementation: validation and remaining work

Updated 30 November 2026. Changes span Ticketing-mobile, Ticketing and Ticketing-back. They have not been deployed by this session.

## Implemented and checked

- Pay small small: 10%, 30%, 50%, 70%, or the remaining balance, calculated against the original order total. For NGN 20,000, 10% is NGN 2,000. The final payment is capped at the remaining balance. Single future event occurrences are supported; recurring templates are rejected for installments.
- Server-authoritative prices, pending inventory holds, serialized capacity checks, strict Paystack reference/amount/currency/environment verification, replay protection and owner/guest-token access.
- Full payment is required for admission. Missed installment deadlines enter support refund review. Support records an externally completed, verified full refund with a unique settlement reference and audit notes. This screen does not initiate money movement.
- Website and app payment-plan screens; website manual-payment and full-refund review screens; per-admission tokens and duplicate scan protection. Online-only admission is rejected by the venue scanner.
- Durable ticket-email retry jobs with a saved provider payload and idempotency key; explicit resend starts a new delivery generation while keeping ticket identity. Resend's provider idempotency window is 24 hours, so this is not a guarantee of exactly-once delivery after arbitrarily long outages.
- Independent commission settlement retries and reversal records; signed attribution tokens; managed promotion campaigns and labeled sponsored placements; internal partner prospect tracking.
- Shared paginated event discovery with Lagos dates, tier availability, group budgets, and private/unpublished exclusions; app load-more and stale-request protection.
- Signed WhatsApp webhooks, inbox deduplication, deterministic discovery, numbered pages, web-checkout fallback, consent withdrawal, service-window checks, bounded retries, support handoff and an admin monitoring page.

## Verification performed

- Website TypeScript and production build passed. Build reports a large JavaScript bundle warning.
- Mobile TypeScript check and six ticket-experience tests passed.
- Twenty-four focused backend payment, discovery, recurrence, review and ticket-template tests passed.
- PostgreSQL rollback-only integration covered partial/final payment, duplicate payment notification, one fulfillment job, online-only rejection, duplicate scanning, refund amount mismatch, reviewed refund and admission revocation.
- Email provider calls were mocked: retries retained identical payloads and idempotency keys after event details changed. No real test email was sent.
- Separate database tests covered discovery exclusions/pagination and concurrent last-ticket purchase protection. Temporary fixture data was rolled back or confined to a generated test schema that was removed.
- Additive backend migrations 026–031 were run successfully against the configured database. The runner is `node scripts/run-feature-migrations.mjs`.

Reusable database checks live in Ticketing-back/scripts: `feature-payment-integration.mjs`, `feature-discovery-integration.mjs`, and `feature-inventory-concurrency.mjs`. Run from the backend directory with its database configuration. These require database access; the concurrency test creates and drops its own randomly named test schema.

## Remaining requirements and release checks

The entire PDF is **not yet complete**. These must not be represented as implemented or production-verified:

- Full conversational WhatsApp booking and payment inside chat; approved out-of-window templates and recurring opt-in digests; full WhatsApp acquisition attribution continuity.
- Receipt attachment storage and malware scanning; verified buyer-email correction/recovery; complete excess-payment and dispute resolution tooling.
- Full SEO/retention requirements, external campaign integrations, and the complete organizer intelligence acceptance matrix.
- Browser visual/mobile-device testing and live Paystack, Resend and Meta acceptance testing. The browser host was unavailable during visual QA. Real provider tests require configured test credentials and allowed test recipients.

WhatsApp is disabled until configured. See [WhatsApp setup](WHATSAPP_SETUP.md); the backend copy is `docs/WHATSAPP_SETUP.md`. Secrets belong only in backend environment settings, never in client variables.

Backend operations pages are website routes `/admin/payment-review`, `/admin/whatsapp`, `/admin/campaigns`, and `/admin/prospects`. Sensitive operations enforce signed superadmin authorization on the backend.

Reference: [Resend idempotency behavior](https://resend.com/docs/dashboard/emails/idempotency-keys).
