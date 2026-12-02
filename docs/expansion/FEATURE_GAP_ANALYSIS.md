# Feature gap analysis

Statuses describe the full module requested in updates.md, not just the existence of a screen. Source evidence: gatewav2 routes/community/experience/organizer/discover, orders modules, db/migrations/024–031, web components/admin and mobile screens.

| Module | Status | Evidence and remaining scope |
| --- | --- | --- |
| 01 Countdown | Partially implemented | Server-authoritative lifecycle, sales milestones, detail countdown/calendar export and configurable in-app reminders exist on web/mobile. Listing cards, branded graphics and full outbound reminder rollout remain. |
| 02 Play | Missing | Plan polls exist, but no quiz attempt/scoring/reward engine. |
| 03 Pulse | Partially implemented | Announcements and plan polls exist; event-wide live hub, stage display, Q&A and tournament tooling absent. |
| 04 Circles | Partially implemented | Circle/plan invitations, chat, voting and coordination exist. Atomic funded group offers are missing. |
| 05 Moments | Partially implemented | ExperienceMemory/ExperienceMedia and moderation primitives exist; guest albums, quotas and full album controls missing. |
| 06 Ambassador | Partially implemented | Campaign/member/click/conversion/payout services and signed attribution exist; expansion needs budgets, eligibility and wider reporting review. |
| 07 WAVI | Partially implemented | OpenAI Responses adapter, validated discovery tools, structured answers, provider boundary, model routing, rate/usage controls and web/mobile UI now exist. Live provider acceptance, authorized writes, organizer/support/WhatsApp/voice workflows and full evaluations remain. |
| 08 Passport | Partially implemented | AttendanceStamp, privacy and perks exist; all requested achievements and loyalty controls not verified. |
| 09 Amplify | Partially implemented | Managed campaigns and labeled discovery placements exist; external advertising, automated billing and full metric coverage missing. |
| 10 Watchlist | Partially implemented | Existing Favorite is exposed on both clients, with organizer following and separate event-start/schedule/cancellation subscriptions. Price, availability and early-bird alerts remain missing. |
| 11 Social graph | Partially implemented | Organizer following exists; performer/venue/category relationships missing. |
| 12 Trailers/stories | Partially implemented | Media assets and streaming exist; ephemeral stories and conversion-linked trailer workflows missing. |
| 13 Microsites | Partially implemented | Public event pages, sponsors, ticketing and share HTML exist; customization, schedules, domains and full SEO need work. |
| 14 Advanced ticketing | Partially implemented | Inventory, coupons, quantity discounts and installments exist; gifting, resale, seating, upgrades and waitlists not complete. |
| 15 Offline scanning | Missing | Current scanner requires network; encrypted device snapshots and conflict synchronization needed. |
| 16 Schedules | Partially implemented | Recurring EventSession exists; do not confuse occurrences with stage/speaker agenda sessions. |
| 17 Vendor marketplace | Missing | CRM vendor prospects do not constitute a booking marketplace. |
| 18 Sponsorship marketplace | Partially implemented | Event sponsor display exists; packages, applications, deliverables and approval marketplace missing. |
| 19 Certificates | Missing | Attendance evidence exists but no deterministic certificate issuance/revocation service. |
| 20 Feedback | Partially implemented | Attendance-gated EventReview exists; surveys and complete post-event reporting missing. |
| 21 Personalization | Partially implemented | Suggestions, favorites, city/category filters exist; hybrid semantic ranking and evaluated personalization missing. |
| 22 SEO | Requires architectural changes | Share HTML and sitemap exist; hash-routed web pages need canonical server-served pages and measured indexing checks. |
| 23 Notifications | Partially implemented | Durable event reminder inbox, quiet hours, schedule/cancellation triggers, deduplication, unsubscribe and web/mobile inbox now exist. Push client rollout and other channels/triggers remain incomplete. |
| 24 First-event waiver | Missing | Needs approved platform commission policy and eligibility rules; processor fees remain separate. |

Cross-cutting deployment and live-provider verification are blocked by external credentials/access. They do not prevent implementing and testing local domain services. No new subscription, ad or commission pricing is authorized by the fee request.
