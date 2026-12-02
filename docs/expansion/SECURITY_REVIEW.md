# Security review

Current slice boundaries:

- Clients never determine charge amounts: backend computes principal from the stored order and checks the reviewed quote against its own fee calculation.
- Payment provider amount, reference, environment and currency checks apply to the gross charge. Credit only net ticket principal; replay does not credit either principal or fee twice.
- Anonymous fee quotes expose no order information. Owner JWT or the original random guest token is still required for initialization.
- Public lifecycle data rejects unpublished and private/circle/invite-only events. It returns aggregate inventory, never attendee identities.
- Currency uses integer minor units. Fee arithmetic uses BigInt division with upward rounding and an explicit maximum supported principal.
- No AI model is authorized to read private records, change ticket prices, buy tickets or issue refunds. No AI integration has been enabled in this slice.

Open release concerns: confirm Paystack dashboard auto-passthrough is off; test actual merchant pricing, international-card handling, provider minimum charge and refund policy in staging. The customer surcharge is 1.5% of principal, capped at NGN 2,000, with no flat charge or gross-up; an international provider-cost difference is not silently charged after checkout.

Previous unresolved items remain: complete receipt scanning, cross-tenant integration tests for all historical routes, offline scanner design, retention and applicable privacy review. This document is not a claim of complete penetration testing.
