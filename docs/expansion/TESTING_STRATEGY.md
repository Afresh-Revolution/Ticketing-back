# Testing strategy

Run from backend: `node --test src/modules/orders/paymentFees.test.js src/modules/orders/paymentRules.test.js src/modules/gatewav2/eventLifecycle.test.js src/modules/gatewav2/discoveryRules.test.js src/modules/gatewav2/recurrence.test.js src/modules/gatewav2/reviewRules.test.js src/shared/services/ticketTemplate.test.js`.

`node scripts/feature-fees-integration.mjs` exercises real PostgreSQL with mocked Paystack/Resend calls and an enclosing rollback: stale quote, gross charge, repeat initialization, principal-only credit, replay, full fulfillment, receipt retry, admission, gross refund and revocation. No provider payment or email is sent. Existing discovery/inventory integration scripts remain available.

Clients: mobile `node node_modules/typescript/bin/tsc --noEmit` and `node --test scripts/ticket-experience.test.cjs`; web `node node_modules/typescript/bin/tsc -b` followed by Vite production build.

Manual staging matrix: free/discount-to-zero/positive tickets, sub-naira input, local/international provider methods, all installment percentages, closing/reopening payment browser, slow/offline quote requests, stale coupons, manual fallback, wrong device clock, overnight/DST countdowns, cancellation and recurring sessions. Visual/device/provider acceptance remains separate from type checks.

Also run `node --test src/modules/gatewav2/eventCalendar.test.js` and `node scripts/feature-lifecycle-integration.mjs` for calendar escaping/line folding and rollback-only lifecycle/saved-event eligibility checks.
