# Database migration plan

Migration `032_payment_processing_fees.sql` is additive and was applied using `node scripts/run-feature-migrations.mjs` from Ticketing-back.

- `payment_attempts.processing_fee_minor`: nonnegative integer kobo, strictly less than gross amount; existing rows default to zero.
- `payment_attempts.fee_policy`: immutable policy identifier for newly initialized attempts.
- `Order.processing_fee_paid_minor`: cumulative verified fees, credited once alongside successful attempt reconciliation.
- Inventory guard: verified principal is `SUM(amount_minor - processing_fee_minor)`. Fees cannot satisfy the admission threshold.

No data was deleted or existing order total rewritten. Old provider references remain verifiable with their original zero-fee accounting. New checkout attempts require a fresh reviewed fee quote. Full-refund review sums gross collected amounts, including fees.

Deploy migration before backend, then both clients. Old clients without a fee-reviewed total receive an upgrade/refresh error instead of an undisclosed new charge. Do not roll back to a backend that counts gross amounts as ticket principal: stop new checkout initialization if necessary while retaining fee-aware webhook reconciliation. Keep financial records; do not drop fee columns as rollback.

Future migrations must reuse existing tables where appropriate, add unique constraints for idempotency, validate tenant access and be tested with rollback-only fixtures. The countdown slice needs no new tables.
