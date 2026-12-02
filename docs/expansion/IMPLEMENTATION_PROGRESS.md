# Implementation progress

## 2 December 2026 — WAVI discovery and event reminders

- Implemented OpenAI Responses adapter, provider-independent orchestration, strict tool/output schemas, bounded context/tool loops, routine/complex model routing, usage reporting and PostgreSQL-backed deduplication/budgets. Authoritative discovery services supply every event card; sensitive operations are not exposed as AI tools.
- Added website `/wavi` and mobile Profile → Ask WAVI, including provider-unavailable states, privacy notice, loading/errors and history erasure. WAVI remains disabled pending server credentials and live staging verification.
- Implemented event reminder subscriptions, schedule/cancellation decisions, quiet hours, durable deduplicated inbox delivery and user-owned read state. Website and mobile event pages expose in-app reminder controls; Account/Profile exposes Notifications.
- Applied migrations 033 and 034 to the configured PostgreSQL database. The earlier migration retry was blocked by review usage limits; execution resumed successfully on 2 December.
- Ten focused WAVI/reminder tests pass. Both rollback-only database integration scripts pass. OpenAI is mocked; reminder tests send no outbound messages. Mobile and website TypeScript pass.
- Final combined regression: 35 backend tests passed, including payment fees, installment boundaries, webhook verification, lifecycle/calendar, discovery, recurrence, reviews, WAVI and reminder rules. Both updated rollback integration scripts pass. Website production/PWA build passes with its existing main-bundle warning (approximately 820 kB before gzip).
- Review fixes include text user-key compatibility, stale replayed event revalidation, mandatory tool search before results, pending reminder invalidation after rescheduling, and scheduled history cleanup.
- See `../wavi-setup.md` and `../event-reminders.md` for configuration, contracts, validation and explicit limitations. Full updates.md implementation remains incomplete. Push client consent/registration, other notification triggers, the broader WAVI workflows and the remaining feature-gap modules are still pending.

## 30 November 2026 — active slice

- Read updates.md and existing feature-validation documentation; inspected package manifests, active routes, migrations and relevant client screens.
- Created source audit, 24-module gap matrix and phased backlog.
- Confirmed fee passthrough is absent from the canonical payment-attempt service; ticket balance must remain separate from processor charges.
- Verified published Paystack Nigerian local pricing. Dashboard automatic fee passthrough must not be combined with Gatewav markup.
- Implemented fee accounting and server-authoritative countdowns as the first cross-platform vertical slices. Added calendar exports on both clients and website saved-event parity using existing Favorite records.
- Full expansion, live-provider verification and browser/device visual acceptance are not complete. No AI tool, prompt, provider or new paid subscription is being claimed as implemented.

### Completed in this slice

- Backend fee quote and reviewed-total validation; gross provider verification; principal/fee separation; free orders remain free; manual transfers exclude Paystack fees.
- Website and mobile checkout/payment-plan fee breakdowns, fee-inclusive payment confirmations and receipts.
- Migration 032 applied to the configured PostgreSQL database; old attempts retain zero-fee compatibility.
- Public lifecycle/countdown API with server time, event timezone, canonical inventory and ticket sales milestones. Web/mobile event detail widgets refresh without using the device wall clock as authority.
- Calendar export with exact UTC instants, stable identifiers, text escaping and UTF-8 line folding; calendar links on both clients.
- Website Save event control, authenticated per-event saved status, mobile save request deduplication, and unpublished/private eligibility checks.
- Created all 13 requested expansion documents. No microservices or dependencies added.

### Validation

- 34 focused backend tests passed, covering money/fee boundaries, provider verification, lifecycle/DST, calendars, discovery, reviews and receipt rendering.
- Rollback-only fee integration passed: stale totals rejected, provider session reused, fees excluded from ticket balance, replay-safe fulfillment, and gross refund review. Paystack and Resend calls were mocked.
- Rollback-only lifecycle integration passed: lifecycle query, calendar export, duplicate saves, removal, unpublished exclusion and authentication.
- Mobile TypeScript and all six ticket-experience tests passed. Website TypeScript and production build passed; Vite still reports its existing large-bundle warning (approximately 810 kB main JavaScript before gzip).
- Browser host remains unavailable on recheck; no claim of visual/mobile-device acceptance.

### Files and contracts

Backend: orders/paymentFees.js, payments.js, orders.routes.js; gatewav2/eventLifecycle.js, lifecycleRoute.js, eventCalendar.js, routes.js, community.js; ticketEmailContext.js, ticketTemplate.js; migration 032 and integration/test files.

Mobile: usePaymentFee, PaystackPaymentAction, EventCountdown; CheckoutScreen, PaymentPlansScreen, EventDetailScreen, EventCommunity; orders/gatewav2 API adapters.

Web: corresponding fee hook/action and countdown components; EventWatchlist; CheckoutPage, PaymentPlansPage, EventDetailPage. See API_CONTRACTS.md for new fee/lifecycle/calendar/saved-status routes.

### Remaining work and dependencies

The full updates.md roadmap is not complete. Next: complete phase-1 notification subscriptions/deduplication, lifecycle cards, SEO and first-event waiver policy; then evaluated WAVI foundations. Quizzes, marketplaces, offline scanners and other gaps remain in FEATURE_GAP_ANALYSIS.md.

Paystack dashboard automatic fee passthrough has not been confirmed. The deployment checklist requires it OFF for this implementation. Live test-provider acceptance, browser/device visuals, and complete end-to-end regression remain release gates. No production deployment occurred. AI prompt/tool/evaluation versions: none implemented in this slice.

### Checkout fee clarification

Changed the customer surcharge to a direct 1.5% of ticket principal (existing NGN 2,000 cap retained), rounded up to whole kobo. No flat NGN 100 and no gross-up. Example: NGN 1,000 + NGN 15 = NGN 1,015. Both clients consume the shared backend quote. New attempts use policy ng-percentage-v2; existing attempts keep their original immutable amounts and remain verifiable. No database migration is required. This surcharge is not a claim to collect VAT or an exact reimbursement of every Paystack provider cost.
