# System architecture

The active architecture is a modular Express/PostgreSQL backend shared by a React/Vite website and an Expo/React Native app. Preserve this architecture; no new microservice or AI dependency is necessary for fee or lifecycle calculations.

Checkout clients request a fee quote, present principal/processing fee/total, create the canonical order and initialize an attempt with the displayed charge. PostgreSQL stores the attempt's gross charge and fee separately. Provider verification checks the gross charge; fulfillment checks only ticket principal. Refund reviews reconcile all collected funds. Organizer revenue and commission remain based on the order's ticket total, not processor fees.

Event countdown clients fetch the lifecycle service. The service reads public event dates, the next recurring occurrence, ticket sales windows, paid orders, unexpired holds and walk-in inventory. Clients advance the returned server clock using monotonic elapsed time and refresh status every 30 seconds. Countdown UI is informative; purchase availability is revalidated by checkout.

Existing Favorite, OrganizerFollow, EventSession, Circle/Plan, notifications, promoter and analytics services remain authoritative. Future WAVI tools call those services; they must not create competing payment or inventory implementations.
