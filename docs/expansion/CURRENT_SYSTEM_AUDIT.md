# Current system audit

Audit baseline: 30 November 2026. Scope: updates.md, the existing feature-validation report and the three sibling repositories. This is a source audit, not a production certification.

| Surface | Actual implementation |
| --- | --- |
| Mobile | Ticketing-mobile: React Native 0.88, React 19, Expo 58, React Navigation, TypeScript. Expo v57 reference read as required by AGENTS.md; dependencies preserved. |
| Web | Ticketing: React 19, Vite 7, TypeScript, React Router, PWA service worker; component pages under src/components, organizer/admin pages under src/admin. |
| Backend | Ticketing-back: Express 4, PostgreSQL pg pool, JWT, bcrypt, Cloudinary, Resend, Paystack; active entry src/index.js. Legacy singular order/event modules coexist with active plural routes. |
| Data | Existing Order/OrderItem/TicketType, EventSession, Favorite, OrganizerFollow, Plan/Circle, media, promoter, review, notification-preference and analytics tables. Additive migrations 026–031 supply payment reliability, discovery operations, WhatsApp, growth and delivery queues. |
| Payments | Backend canonical order amounts, coupon validation, installment principal, inventory locks, verified attempts, guest access tokens, reviewed refunds and durable fulfillment. Processor fee passthrough was missing. |
| Discovery | Structured SQL-backed discovery, filters, pagination, signed attribution, public detail/share pages and sitemap route. Most frontend routing is hash based; full SSR SEO remains a gap. |
| Community | Existing circles, invitations, roles, chat, plan voting/budgets/memories; preserve and extend these tables. |
| Messaging | Expo notifications, preferences, backend notification facilities and WhatsApp queues. WhatsApp currently offers deterministic discovery and web checkout, not a full AI assistant. |
| AI | Source search found no existing OpenAI/Gemini/Anthropic integration. No model, provider account, privacy policy or measured AI evaluation baseline has been established. |
| Verification | Online scanner with per-admission and group-code checks. No verified encrypted offline scanner synchronization implementation found. |

Existing regression coverage includes payment rules, discovery dates/budgets, recurrence, attendance reviews, ticket email rendering, community tests and rollback-only payment/inventory integrations. Existing user modifications are preserved. Production metrics and live provider outcomes are unknown, not zero.
