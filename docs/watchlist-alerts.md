# Watchlist inbox alerts

Migration `036_watchlist_alerts.sql` adds opt-in price, availability and sales-deadline preferences to existing event subscriptions. It has been applied to the configured database. Existing subscriptions default to all three new options off.

Both clients expose these controls with event reminders. The worker compares authoritative ticket prices and purchasability with the saved snapshot. It alerts on a changed lowest available price, unavailable-to-available transition, and actual ticket-tier sales deadlines within 24 hours (including early-bird tiers configured with a deadline). No deadline or scarcity is invented.

Alerts use the existing inbox, quiet hours and deduplication keys. Sales-deadline alerts are skipped if quiet hours defer them past the deadline. Cancellation, postponement and completion suppress new commercial alerts. Delivery checks run in bounded batches; changes between polling intervals may not be observed. Identical price/deadline versions are suppressed for the subscription lifetime to prevent repeated alerts.

Client subscriptions remain inbox-only. WAVI now retrieves the signed-in user's saved events and active subscriptions with bounded pagination. Its management tool renders the same editable subscription controls used on event pages in both clients. The model cannot supply a user ID or write preferences; the user must explicitly save or remove a subscription. Every save uses the authenticated notification service and revalidates the event.

Watchlist tool authorization tests and a rollback-only PostgreSQL integration pass with OpenAI mocked. Live provider and native device acceptance remain outstanding. Full outbound channel rollout belongs to module 23 and remains incomplete.
