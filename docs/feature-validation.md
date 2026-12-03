# Gatewav feature implementation: validation and remaining work

Updated 30 November 2026. Changes span Ticketing-mobile, Ticketing and Ticketing-back. They have not been deployed by this session.

## Expansion continuation

The updates.md audit and phased implementation are tracked in [expansion progress](expansion/IMPLEMENTATION_PROGRESS.md) and the [24-module gap matrix](expansion/FEATURE_GAP_ANALYSIS.md).

Added Paystack processing-fee quotes and checkout breakdowns on web/mobile, separate installment fee accounting, fee-inclusive receipts, server-authoritative event countdowns, calendar exports and web saved-event controls. Migration 032 was applied. The fee and lifecycle database integration checks passed with test changes rolled back and providers mocked.

For a NGN 20,000 full Paystack payment, the checkout surcharge is NGN 300 (1.5%), giving NGN 20,300 due. A NGN 1,000 ticket becomes NGN 1,015. A 10% installment is NGN 2,000 principal plus NGN 30 processing fee. The surcharge is capped at NGN 2,000 per payment; no flat NGN 100 or fee-on-fee gross-up is added. It is labeled processing fee, not VAT. Free tickets and direct manual transfers do not get a Paystack fee. Fees are calculated per payment, not credited toward ticket principal.

**Release prerequisite:** Paystack dashboard “Pass fees to customers” must be OFF when Gatewav adds the fee. Its current setting is unverified. See [deployment checks](expansion/DEPLOYMENT_CHECKLIST.md). The full expansion remains incomplete; no AI or provider integration is being claimed as live-verified.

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

### Validation update — 3 December 2026

- All 76 backend unit tests passed, followed by a new concurrent-withdrawal-review regression (77 tests total).
- Mobile and website TypeScript checks passed. Website production build passed with the existing large-bundle warning. Six mobile ticket-experience tests passed.
- WAVI PostgreSQL integration passed with OpenAI mocked: authenticated watchlist retrieval, user-confirmed preference controls, request deduplication, visibility checks, usage accounting and history removal. All fixtures rolled back.
- Extended payment/Passport PostgreSQL integration passed: no stamp before a real scan, one stamp after check-in, duplicate award prevention, benefit quota enforcement, payment replay protection, mocked email delivery, admission rejection/replay and reviewed refund revocation. All fixtures rolled back.
- Withdrawal creation and review now serialize per event, revalidate balances and commission, and update only the exact pending request. Stable transfer references replace timestamps; ambiguous provider errors no longer authorize manual payouts. Live provider settlement/reconciliation remains unverified.
- The gap-analysis table remains the source of truth for incomplete modules. Passing these checks does not establish that every feature is implemented or that native visual acceptance is complete.

The entire PDF is **not yet complete**. These must not be represented as implemented or production-verified:

- Full conversational WhatsApp booking and payment inside chat; approved out-of-window templates and recurring opt-in digests; full WhatsApp acquisition attribution continuity.
- Receipt attachment storage and malware scanning; verified buyer-email correction/recovery; complete excess-payment and dispute resolution tooling.
- Full SEO/retention requirements, external campaign integrations, and the complete organizer intelligence acceptance matrix.
- Browser visual/mobile-device testing and live Paystack, Resend and Meta acceptance testing. The browser host was unavailable during visual QA. Real provider tests require configured test credentials and allowed test recipients.

WhatsApp is disabled until configured. See [WhatsApp setup](whatsapp-setup.md); the backend copy is `docs/WHATSAPP_SETUP.md`. Secrets belong only in backend environment settings, never in client variables.

Backend operations pages are website routes `/admin/payment-review`, `/admin/whatsapp`, `/admin/campaigns`, and `/admin/prospects`. Sensitive operations enforce signed superadmin authorization on the backend.

Reference: [Resend idempotency behavior](https://resend.com/docs/dashboard/emails/idempotency-keys).
