# Architecture

## Runtime path

Fastify owns HTTP routes, JWT authorization, validation, OpenAPI, and error formatting. PostgreSQL is the system of record for identities, orders, payment events, offers, support requests, and order-event audit history. Redis holds ephemeral rider geo/last-seen data, active-order sets, and tracking Pub/Sub channels.

When a restaurant marks a paid order `READY`, the HTTP handler only enqueues work. BullMQ's `tomato-dispatch` worker locks the order in PostgreSQL, selects fresh nearby riders from Redis GEO, reserves capacity transactionally, and creates one offer. Delayed expiry work and a two-second recovery sweep re-enqueue recoverable orders. A rider accept is also transactionally locked, so only one assignment can win.

## Tracking and support

The tracking endpoint checks the requester against the order participants before opening a Redis subscription. It emits an immediate snapshot with a phase-based ETA and persisted delay reason; rider location pings and order status changes publish later events. SSE is intentionally one-way and has a heartbeat for intermediaries.

Support first authorizes the referenced order. With LLM settings present, it calls an OpenAI-compatible chat endpoint and exposes only the authorised status/delay facts through the `get_order_status` tool. Without a usable LLM response it returns fixed rules based on the same persisted facts. Each request is recorded in `support_requests` with source and tools used.

## Operational notes and limits

- Development URLs must be dedicated cloud development database/Redis services; never run migrations, seed data, or tests against production.
- The Render deployment can sleep on its Free plan. `/health` is safe for an external monitor, but that plan cannot guarantee continuous availability.
- ETA is an intentionally simple phase heuristic, not route or traffic prediction.
- The dispatch worker, recovery sweeper, SSE transport, and LLM tool-call exchange are not fully end-to-end verified against cloud services. Only the focused ETA and fallback unit tests were run for this phase.
