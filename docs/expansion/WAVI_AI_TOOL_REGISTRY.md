# WAVI tool registry plan

Implemented: `search_events` and `get_event` in modules/wavi/waviCore.js. Both call existing discovery services and return bounded public event records. `get_event` only accepts IDs retrieved during the current request. Unknown tools and extra arguments fail closed. No write tools are exposed.

The table below remains the candidate expansion registry; names other than the two above are not registered AI tools.

| Candidate | Existing authority | Permission | Side effects |
| --- | --- | --- | --- |
| searchEvents | gatewav2/discover.js | Public published inventory, validated bounded filters | None |
| getEventLifecycle | gatewav2/lifecycleRoute.js | Public eligible event | None |
| getUserWatchlist | community.listFavorites | Verified current user | None |
| saveEvent/removeSavedEvent | community.toggleFavorite | Current user plus event eligibility | User-scoped write; clear user intent |
| getUserPaymentPlans | orders.payments.myPlans | Current user only | None; never expose guest tokens |
| getOrganizerAnalytics | organizer services | assertManager for selected event | Read only |

Every eventual definition needs input/output schemas, resource authorization, timeout, rate limit, audit classification and confirmation policy. Do not register quiz, campaign launch, refund, certificate or vendor tools before the corresponding domain service and evaluation gate are complete.
