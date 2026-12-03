# WAVI setup and current capabilities

OpenAI is the selected primary provider. WAVI uses the Responses API through a server-only adapter; no API key belongs in Expo, Vite, browser storage or mobile builds. Gemini and Anthropic can be added by implementing the same adapter contract. They are not implemented or silently used as fallbacks.

## Configure the backend

These variables are present in Ticketing-back/.env.example and missing entries were added to its local .env without replacing existing values:

```dotenv
WAVI_ENABLED=false
WAVI_PROVIDER=openai
OPENAI_API_KEY=
WAVI_MODEL_ROUTINE=gpt-5-mini
WAVI_MODEL_COMPLEX=gpt-5.4
WAVI_PLAY_DRAFTS_ENABLED=false
WAVI_USER_DAILY_REQUESTS=30
WAVI_GLOBAL_DAILY_REQUESTS=500
WAVI_GLOBAL_DAILY_TOKENS=1000000
```

1. Put a restricted project API key in the backend deployment's secret manager. Configure spending limits and alerts in the OpenAI project. Never commit the key or paste it into chat.
2. Run `node scripts/run-feature-migrations.mjs` before starting the updated backend. Migration 034 stores request deduplication, conversation history and usage; migration 037 provides Play quiz and audit storage.
3. In staging, set `WAVI_ENABLED=true`, restart the backend, and check `GET /api/wavi/status`. Keep `WAVI_PLAY_DRAFTS_ENABLED=false` unless the organizer-draft workflow is separately approved for staging. Keep both production flags off until live provider acceptance passes.
4. Sign in and open **Account → Ask WAVI** on the website, or **Profile → Ask WAVI** in the app. Test a city/date/budget query, no matches, follow-up clarification, provider outage and daily limits. Compare every returned card with the event's canonical checkout data.
5. Authorized administrators can inspect `GET /api/wavi/admin/usage`; users can inspect their own `/api/wavi/usage`. Usage reports actual provider input/output tokens, models, tool calls and request status. Token limits reserve conservative headroom for concurrent requests; they are not monetary billing estimates.
6. To test organizer quiz drafts in staging only, enable `WAVI_PLAY_DRAFTS_ENABLED=true` after WAVI is enabled. An authorized event organizer can generate a bounded draft from event details. The server validates and stores it unpublished, audits creation, and makes repeated request IDs idempotent. Organizers must verify every question and answer before saving changes or publishing. This endpoint does not issue rewards or grant publishing approval.

## Implemented boundary

- Authenticated event discovery through the existing public event service.
- Strict structured output and function schemas, independent argument validation, bounded tool rounds and context, provider timeout, safe failure messages.
- Routine model for the first two rounds; complex model for further planning. Four rounds and six tool calls maximum. Operators can override both model names server-side.
- Server-rendered factual answers: only IDs observed in tool results can become event cards. Visibility, availability and price are checked again before returning a result, including a replayed request.
- PostgreSQL-backed per-user and global daily request/token controls, one active request per user and immutable request-key matching. No automatic paid retries.
- Provider `store:false`; no personal account records, order details or credentials are included in tool results. User messages are sent to OpenAI; the UI explains this before submission.
- User-owned conversation history, bounded to six previous messages. History is unavailable after seven days and scrubbed by hourly maintenance or the next chat request. Deleting history clears message/response content immediately; minimal usage and deduplication metadata remains. Workers must be running for scheduled cleanup.
- No AI tool performs writes, payment, refund, messaging, SQL, shell or arbitrary-URL actions. The separately gated organizer endpoint can create only an unpublished quiz draft after event-manager authorization; it cannot publish or issue rewards. Approval-token write workflows remain future work.

The current implementation is discovery plus opt-in, organizer-reviewed Play quiz drafts, not the complete WAVI specification. Broader organizer assistance, support knowledge retrieval, WhatsApp AI, voice, embeddings, persistent agent plans and approved write tools remain unfinished. Live OpenAI acceptance and browser/device visual checks have not been performed.

## Validation commands

```text
node --test src/modules/wavi/waviCore.test.js
node scripts/feature-wavi-integration.mjs
```

The integration test rolls back its PostgreSQL changes and mocks OpenAI. It does not spend API credits.

Official references: [Responses quickstart](https://developers.openai.com/api/docs/quickstart), [function calling](https://developers.openai.com/api/docs/guides/function-calling), [structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs).
