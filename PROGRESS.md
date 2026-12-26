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

## Not done

- Phase 3 integration verification is partially unverified. One real development-infrastructure run passed the parallel-dispatch/parallel-accept case (single accepted offer and assignment). The late-accept/cancel-race and capacity/Redis-flush cases timed out under slow cloud development services; do not treat them as passed. The later long-timeout run was stopped at the user's request.

## Next

- Commit Phase 3, then continue with Phase 4 tracking and ETA.

## Assumptions

- Docker Compose is intentionally omitted: local development and tests use cloud development `DATABASE_URL` and `REDIS_URL` values from an untracked `.env`.
- No production endpoint may be used for migrations, seed, or tests.
- The deployed service is on Render's Free plan: it can sleep after 15 minutes idle; use an external `/health` monitor every 10 minutes as required by the brief. Render's free tier alone cannot guarantee uninterrupted availability through 31 Jan 2027.
