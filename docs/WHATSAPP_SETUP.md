# Gatewav WhatsApp setup

The integration runs in **Ticketing-back**. Add the variables below to that project's `.env` for local development and to the backend hosting service's environment for production. Do not put secrets in Expo `EXPO_PUBLIC_*` or Vite `VITE_*` variables.

```dotenv
WHATSAPP_ENABLED=false
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_PUBLIC_NUMBER=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_APP_SECRET=
WHATSAPP_VERIFY_TOKEN=
WHATSAPP_GRAPH_VERSION=v27.0
WHATSAPP_DAILY_MESSAGE_LIMIT=1000
WHATSAPP_RETENTION_DAYS=30
```

| Variable | Value to supply |
| --- | --- |
| `WHATSAPP_ENABLED` | Set to `true` only when the account, webhook and required credentials are configured. |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta's phone-number asset ID, not the telephone number or business account ID. |
| `WHATSAPP_PUBLIC_NUMBER` | The customer-facing registered number with country code and digits only, for example `234…`. Used for click-to-chat buttons. |
| `WHATSAPP_ACCESS_TOKEN` | A system-user token assigned to the business's WhatsApp assets with the required messaging permissions. |
| `WHATSAPP_APP_SECRET` | App secret from the Meta app's Basic settings. Used to authenticate incoming POST webhooks. |
| `WHATSAPP_VERIFY_TOKEN` | A long random value chosen by you. The identical value goes into Meta's webhook Verify token field. This is not the access token. |
| `WHATSAPP_GRAPH_VERSION` | A Graph API version supported by your app. `v27.0` appears in Meta's current access-token documentation; confirm support in your app dashboard before enabling. |
| `WHATSAPP_DAILY_MESSAGE_LIMIT` | Maximum outbound attempts per UTC day. This is an application cap, not a Meta free-message allowance or price estimate. |
| `WHATSAPP_RETENTION_DAYS` | Retention period for completed messaging metadata and resolved sessions. Unresolved support conversations are retained for review. |

## Configure Meta and the backend

1. Create or select the Gatewav Meta business app, add WhatsApp, and register the intended business number. Use Meta's test number/allowed test recipients first.
2. Create a system user in Business settings and assign the app and relevant WhatsApp/Messaging assets. Generate its access token with the required `whatsapp_business_messaging`, `whatsapp_business_management`, and applicable `business_management` permissions. Store it only in the backend environment.
3. Fill the variables above. Keep `WHATSAPP_ENABLED=false` while configuring. Generate `WHATSAPP_VERIFY_TOKEN` using a password manager or a cryptographically secure random generator.
4. From `Ticketing-back`, run `node scripts/run-feature-migrations.mjs`. Migrations 026–031 have already been applied to the configured database in this development session; this command is also available for other deployments.
5. Deploy/restart the backend with HTTPS and the new source. Editing the local `.env` does not update Render's environment. Keep at least one backend process running because durable queue workers execute in the backend process.
6. In Meta App Dashboard → WhatsApp → Configuration (or Use cases → Customize → Configuration), use:

   - Callback URL: `https://ticketing-back.onrender.com/api/whatsapp/webhook`
   - Verify token: the exact value of `WHATSAPP_VERIFY_TOKEN`

7. Verify and save, then subscribe to the **messages** webhook field and ensure the app is subscribed to the intended business account. GET verification returns Meta's challenge; POST requests require a valid `X-Hub-Signature-256` signature.
8. Set `WHATSAPP_ENABLED=true`, restart the backend, and test with an allowed test recipient. The website and app retrieve `/api/whatsapp/config` and show “Ask on WhatsApp” when configuration is complete. No mobile or website secret is needed.
9. Complete Meta's applicable production onboarding, business/number verification, app permissions, and billing setup before public use. Check your account's actual prices and limits; the application does not assume free delivery.

## Verify behavior

- Send `Events in Jos this Friday after 6pm under ₦5,000`, followed by `Only music`, `Show more`, `Back`, and `Details of number 3`.
- Send `Two tickets this weekend for ₦10,000` and confirm that it asks whether the budget is per ticket or total. Explicit dates use `YYYY-MM-DD`; month-only dates require a year.
- Send `STOP` and confirm marketing consent is withdrawn. Buying a ticket never grants marketing consent.
- Send `SUPPORT` and confirm the session is handed off and automated discovery pauses. Authorized staff can assign or resolve handoffs through the operations API.
- Replay a signed test webhook and confirm the inbound message ID is processed once. An invalid signature must return 401.
- Confirm expired 24-hour service windows suppress free-form replies. The current fallback is the website/email: approved-template sending and recurring marketing digests are not enabled by this configuration.
- Paystack and manual payment remain authoritative backend flows. WhatsApp directs buyers to guest web checkout; chat messages and receipt claims cannot mark an order paid.

## Operations and limits

Website admin page: `/admin/whatsapp` provides queue monitoring and handoff assignment/resolution.

Superadmin endpoints: `GET /api/whatsapp/admin/health`, `GET /api/whatsapp/admin/handoffs`, and `POST /api/whatsapp/admin/handoffs/:contactId` with an `assign` or `resolve` action. Use a signed admin bearer token. Do not share tokens in screenshots or support tickets.

Queues are stored in PostgreSQL (`whatsapp_inbox`, `whatsapp_outbox`), with separate delivery-status events and consent. The current implementation uses numbered text pages, not WhatsApp Flows. It offers deterministic supported discovery filters and a web booking fallback; full conversational booking, approved out-of-window templates, receipt attachments/scanning, recurring digests and advertising attribution require further implementation and acceptance testing.

The backend account credentials have not been supplied and no real WhatsApp message has been sent during implementation. Live verification remains necessary after setup.

## Official references

- [Meta webhook configuration and signature verification](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint)
- [Meta access-token setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens)
- [Meta service messaging and the 24-hour window](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)
