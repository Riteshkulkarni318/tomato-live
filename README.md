# Tomato Live

Fastify/TypeScript backend for paid restaurant orders, rider dispatch, live tracking, and order support.

## Local development

Copy `.env.example` to an untracked `.env`. `DATABASE_URL` and `REDIS_URL` must point to dedicated development services, never production. Docker is not used locally.

```powershell
npm install
Copy-Item .env.example .env
npm run migrate
npm run seed
npm run dev
```

`GET /health` is dependency-free. OpenAPI is at `/docs`. Production is built remotely from the included Dockerfile.

## API overview

All endpoints except health, auth registration/login, evaluator actors, and the signed payment webhook use `Authorization: Bearer <token>`.

- `POST /api/orders` — customer order creation; requires `Idempotency-Key`.
- `GET /api/orders/:id`, `POST /api/orders/:id/status` — authorized order reads and state changes.
- `POST /api/payments/webhook` — signed `payment.succeeded` event; payment is required before restaurant acceptance.
- `POST /api/riders/:id/location`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept` — rider location and offer flow.
- `GET /api/orders/:id/tracking` — authorized SSE stream. It first emits status, delay reason, and ETA, then status and active-rider location events.
- `POST /api/support/ask` — `{ "question": "...", "order_id": "<uuid>" }`; returns an LLM response when configured, otherwise a deterministic delay/status answer. It has a stricter per-user quota; all other authenticated endpoints allow 1200 requests/minute per user.

The webhook HMAC header is `X-Signature: t=<unix-seconds>,v1=<sha256>`, computed over `<timestamp>.<raw body>` using `WEBHOOK_SECRET`.

## Configuration

`LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` enable the OpenAI-compatible support integration. It uses an authorised `get_order_status` tool call. If any are absent or the provider fails, support stays available through rules; no provider is required for local development.

## Verification status

Focused unit tests have passed once for ETA calculation and the support rules fallback. Existing Phase 3 integration work passed one parallel dispatch/accept case on development services, but late-accept/cancel-race and capacity/Redis-flush checks timed out and remain unverified. SSE, a real LLM provider, and cloud development services have not been end-to-end tested in the current phase.

See [ARCHITECTURE.md](ARCHITECTURE.md) for component boundaries and operational constraints.
