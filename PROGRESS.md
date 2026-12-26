# Progress

## Done

- Project setup, strict TypeScript configuration, `.env.example`, `.gitignore`, and Render `Dockerfile`.
- Full initial SQL migration covering auth, orders, events, idempotency, riders, offers, locations, payments, dispatch, and support.
- Standard API errors, Zod validation, JWT bearer authentication and role middleware.
- Register/login, development demo seed, evaluator actor creation, dependency-free health, and Swagger UI.
- Unit-level API tests for health/docs, auth, authorization, error shape, and evaluator actors; `npm test` and `npm run build` pass.
- Phase 1D deployment verified on 2026-12-26 at `https://tomato-live-u6vw.onrender.com`: `/health` returned 200 with `{"status":"ok"}`, `/docs` returned Swagger UI, and eval actors created 1 rider, 1 restaurant, and 1 customer with seven-day JWTs.
- Phase 2: order creation with transactional idempotency, authorized reads, locked role-based status transitions/cancellation, and signed raw-body payment webhooks. Tests cover illegal transitions, parallel same-key creation, forged/stale signature rejection, duplicate events, and wrong payment amount; `npm test` and `npm run build` pass.
- Phase 3 implementation: Redis GEOADD/ZADD rider pings with 60-second offline removal, rider offer APIs, BullMQ dispatch/expiry worker, recovery sweep, transactional offer reservation/acceptance/expiry, and exact-once rider-load release on cancellation/delivery. Dispatch is queue-driven: a READY HTTP request only enqueues a BullMQ job; the worker performs all candidate selection and writes.
- Phase 4 tracking: authenticated `GET /api/orders/:id/tracking` SSE emits an initial status/delay/phase-based ETA snapshot, then status and active-rider location updates via Redis. The focused ETA test passed once.
- Phase 4 support: authenticated `POST /api/support` authorizes an order before exposing facts, asks a configured OpenAI-compatible LLM through the `get_order_status` tool, and falls back to deterministic status/delay rules when the LLM is unavailable. Payment and order transitions persist customer-facing delay reasons. The focused fallback test passed once.
- README and ARCHITECTURE documentation now describe the current API, worker/recovery boundary, tracking/support design, development-only infrastructure rule, and unverified paths.
- Protected endpoints now enforce a Redis 1200-request/minute limit keyed exclusively by JWT subject, never client IP. `POST /api/support/ask` has its own strict 12-request/minute user quota; evaluator actors and the payment webhook are unthrottled. The focused keying test passed once.
- Final `npm run build` passed. `git diff --check` passed; cloud/database/Redis integration checks were deliberately not rerun.

## Not done

- Phase 3 integration verification is partially unverified. One real development-infrastructure run passed the parallel-dispatch/parallel-accept case (single accepted offer and assignment). The late-accept/cancel-race and capacity/Redis-flush cases timed out under slow cloud development services; do not treat them as passed. The later long-timeout run was stopped at the user's request.
- SSE connections against the cloud Redis/HTTP stack have not been integration-tested; the focused ETA unit test is the only Phase 4 verification so far.
- The configured LLM tool-call path has not been tested against a real provider; only its rules fallback is verified.

## Next

- Review and commit the Phase 4 tracking, support, documentation, and user-keyed rate-limit changes. The optional simulator was intentionally not added.

## Assumptions

- Docker Compose is intentionally omitted: local development and tests use cloud development `DATABASE_URL` and `REDIS_URL` values from an untracked `.env`.
- No production endpoint may be used for migrations, seed, or tests.
- The deployed service is on Render's Free plan: it can sleep after 15 minutes idle; use an external `/health` monitor every 10 minutes as required by the brief. Render's free tier alone cannot guarantee uninterrupted availability through 31 Jan 2027.
