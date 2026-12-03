# First-event commission waiver

Migration `035_first_event_waiver.sql` installs the promotion policy, eligibility reviews, publication history, atomic redemption and audit records. It has been applied to the configured database.

Super administrators manage the promotion and organizer eligibility in Withdrawals on the website and app. Configure the start and optional expiry, enable the policy, and review the organizer before their first publication. Record the verification reason. The promotion defaults disabled; installing it does not activate an offer.

The first eligible published event receives zero platform commission. Drafts do not consume the offer. Processor charges remain separate. Existing grants survive promotion expiry. Cancellation, deletion or republishing does not reset the benefit. A normalized email identity hash prevents reuse of the same reviewed email across recreated accounts; administrative identity review is still necessary to detect different-email abuse.

Organizer views show eligibility, the granted event, pending savings and approved payout savings. Approval accounting is not evidence of bank settlement. Reports track subsequent publication by participating organizers.

Payout creation and review share a PostgreSQL advisory lock per event. Both recheck current paid revenue, event ownership, cancellation/postponement and commission. Review updates only the exact pending withdrawal, with no event-wide fallback. Merchandise revenue uses the same rollup as the withdrawal preview. Requests invalidated by changes must be rejected and recreated.

Transfer references are deterministic per withdrawal. Ambiguous provider errors fail closed and require reconciliation; they do not authorize a manual payout. Existing pre-change transfers must be reconciled by their original references before any retry. Provider settlement and reconciliation acceptance remain outstanding, so this module is not marked fully complete.

Validation: fee and payout-review tests, stable transfer-reference tests, a mocked concurrent-review test, rollback-only PostgreSQL redemption tests, and web/mobile TypeScript checks passed. Tests send no transfers or messages.
