# WAVI architecture proposal

Status: discovery foundation implemented on 2 December 2026. OpenAI was selected by the user as primary provider. See ../wavi-setup.md for the implemented boundary and remaining work.

Use one orchestrator for web, mobile and WhatsApp: authenticate session, validate intent, load authorized context, select an allowlisted tool, independently authorize its resource, execute a bounded domain call, validate a structured response and record minimal usage/audit data. Existing deterministic discovery can remain a fallback without describing itself as a fully implemented AI system.

The OpenAI Responses adapter uses strict structured outputs/function calls and store:false. The core consumes normalized calls, results, usage and opaque continuation state. Gemini/Anthropic adapters can be added without changing domain services, but are not implemented or automatically used. Routine requests use configurable gpt-5-mini; further planning after two rounds uses configurable gpt-5.4. Core purchases and reconciliation never await AI. Live quality, latency, language coverage and provider acceptance remain to be evaluated.

Start with public event search/details and approved support knowledge. RAG is for policy/text retrieval; availability and money use live services. Private documents need access checks before retrieval. Do not add pgvector until a retrieval evaluation demonstrates value over PostgreSQL search.

Later write workflows require exact-payload approval tokens, expiry, replay prevention, fresh authorization and durable state. No generic public tool execution, raw SQL, arbitrary URL fetch or shell tool is acceptable.
