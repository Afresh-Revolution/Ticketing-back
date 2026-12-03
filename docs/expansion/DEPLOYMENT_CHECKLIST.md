# Deployment checklist

This session does not deploy production.

1. Confirm the merchant's actual Paystack tariff and that **Settings → Preferences → Pass fees to customers is OFF**. Gatewav calculates and adds the fee; enabling both would double-charge. The dashboard setting has not been verified here.
2. Apply migration 032 before releasing the backend, then release web/mobile together. Existing attempts remain reconcilable; older clients without the reviewed total need updating.
3. Verify staging fees for percentage-only charges and the NGN 2,000 cap, coupons, free orders, installments, provider minimum charges and international-card behavior.
4. Verify refund evidence against the full gross amount. Ticket face price, promoter commission and organizer principal revenue must exclude processor fees.
5. Test countdowns with event timezone, session dates, ticket windows, cancellations and device clock skew. Run browser/device accessibility and responsive checks.
6. Run the documented unit/integration suites, provider test transactions and receipt checks. Inspect queue failures and charge/ledger mismatches before controlled rollout.
7. In an incident, stop new initialization but keep fee-aware verification and webhook reconciliation running. Do not revert to code that credits gross charges as ticket principal.

Apply migrations 033–039 before releasing the notification, WAVI and Pulse additions. See ../wavi-setup.md for server-only OpenAI credentials, model routing and budgets. WAVI and WAVI Play drafts default off until separately approved and staging acceptance passes. Keep history-maintenance workers running even when WAVI is disabled. Pulse requires an authorized staging rehearsal; its first event clients poll every 20 seconds rather than using realtime transport. See ../event-reminders.md for queue behavior and the in-app-only client rollout. WhatsApp configuration remains documented in ../whatsapp-setup.md.
