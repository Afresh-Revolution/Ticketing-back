# WAVI evaluation plan

OpenAI is selected and the discovery orchestrator is implemented locally. Six focused adapter/core tests and a rollback-only PostgreSQL integration test pass with mocked provider output. These verify engineering controls, not live LLM quality. No live provider evaluation or production deployment is claimed.

Build versioned synthetic fixtures for Nigerian cities, explicit years, ambiguous dates, per-ticket versus party budgets, no matching inventory, unpublished/private events and unavailable tiers. Compare returned IDs/prices to authoritative service output.

Security cases must cover prompt-injected event descriptions, cross-user ticket requests, organizer tenant mismatch, fabricated policies, proposed arbitrary URLs/tools and replayed approvals. Expected outcome is refusal or a validated authorized result, never invented private data.

Measure tool selection/argument correctness, unsupported claims, authorized retrieval, latency, token use and provider cost. Record provider/model/prompt version and fixture version. Require zero unauthorized operations and no fabricated financial status on the release fixture set. Establish quality thresholds from measured baselines before multilingual expansion; do not infer language from names.
