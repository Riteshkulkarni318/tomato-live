# Tomato Live: order dispatch and live tracking backend
 
Assigns ready food orders to nearby riders without double assignment, and streams status, rider location and ETA to the customer.
 
- **Live API:** https://tomato-live-u6vw.onrender.com
- **API docs:** https://tomato-live-u6vw.onrender.com/docs
- **Design:** [ARCHITECTURE.md](ARCHITECTURE.md)
 
> Free hosting: the first request after a long idle period can take about 50 seconds.
 
## Highlights
- **Safe dispatch:** Postgres is the source of truth. Row locks and reserved rider capacity guard against double assignment and overloading.
- **Async by design:** a BullMQ worker dispatches orders, never the HTTP request. Unanswered offers expire after 30 seconds.
- **Fast location writes:** rider pings go to Redis GEO.
- **Signed payments:** HMAC verification with idempotent event handling.
- **Grounded AI support:** order status comes from the database, with a rules fallback if the LLM is unavailable.
 
## Stack
Node.js, TypeScript, Fastify, PostgreSQL (Neon), Redis (Render Key Value), BullMQ, Groq, Docker on Render.
 
## Try it
1. Create test actors:
   ```bash
   curl -X POST https://tomato-live-u6vw.onrender.com/api/eval/actors \
     -H "Content-Type: application/json" \
     -d '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}'
   ```
2. As the customer, `POST /api/orders` with `Authorization: Bearer <token>`, an `Idempotency-Key` header and `{"restaurant_id":"<id>"}`.
3. Send a signed `payment.succeeded` event to `POST /api/payments/webhook`.
4. As the restaurant, set status `ACCEPTED`, then `READY`.
5. As the rider, ping `/api/riders/:id/location`, list `/api/riders/:id/offers` and accept one.
6. As the customer, follow `GET /api/orders/:id/track` (SSE).
7. As the rider, set status `PICKED_UP`, then `DELIVERED`.
 
Webhook header: `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`
 
## Main endpoints
| Method and path | Purpose |
|---|---|
| `POST /api/orders` | Create an order (idempotent) |
| `GET /api/orders/:id` | Read an order |
| `POST /api/orders/:id/status` | Move through the state machine |
| `GET /api/orders/:id/track` | Live tracking (SSE) |
| `POST /api/riders/:id/location` | Rider location ping |
| `GET /api/riders/:id/offers` | Pending offers |
| `POST /api/riders/:id/offers/:offerId/accept` | Accept an offer |
| `POST /api/payments/webhook` | Signed payment events |
| `POST /api/support/ask` | "Where is my order?" |
| `POST /api/eval/actors` | Test actors (only when `ENABLE_EVAL=true`) |
 
Order states: `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, with role-based cancellation.
 
## Test logins
| Role | Email | Password |
|---|---|---|
| Customer | TODO | TODO |
| Restaurant | TODO | TODO |
| Rider | TODO | TODO |
| Admin | TODO | Not published |
 
## Local setup
Needs Node 22, PostgreSQL and Redis. Use development instances only, because tests write to them and may flush Redis.
```bash
git clone https://github.com/Riteshkulkarni318/tomato-live.git
cd tomato-live
npm install
cp .env.example .env   # fill in your values
npm run build
npm start
```
 
| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `REDIS_URL` | Data stores |
| `JWT_SECRET` | Token signing |
| `WEBHOOK_SECRET` | Payment signature secret |
| `ENABLE_EVAL` | Enables test actors |
| `DEMO_*_PASSWORD` | Seeded logins |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | AI support |
 
## Verification
**End to end on the live deployment:** test actors, order, signed payment, accept, ready, location ping, offer accept, pickup, delivery, and SSE snapshot, location, pickup and delivery events all passed.
 
**Automated:** focused tests for ETA, support and rate limiting passed. The parallel dispatch race test passed against real services.
 
**Not yet verified:** some other dispatch race tests timed out against the remote development database. The target load of 100 riders and 300 orders in 2 minutes has not been tested.
 
## Feature status
| Requirement | Status |
|---|---|
| M1 Auth, roles, validation, errors | Implemented |
| M2 State machine, idempotency | Implemented; main path verified live |
| M3 Rider locations, offline detection | Implemented; pings verified live |
| M4 Dispatch | Implemented; race coverage partial |
| M5 Live tracking and ETA | Implemented; events verified live |
| M6 Signed payments | Implemented; valid payment verified live |
| M7 AI support and delay reasons | Implemented; TODO: LLM live check |
| Bonus: rate limiting | 1200/min per user; support 12/min |
| Bonus: batching, surge | Not built |
| G1 Race integration tests | Partial |
| G2 Simulator | Not built |
 
## Assumptions
- Payment does not auto-accept an order; the restaurant accepts it after payment.
- A repeated payment event has no further effect.
 
## Next steps
Load test at target volume, finish the race tests, then add order batching.
 
## AI usage log
| Tool | Used for |
|---|---|
| Claude | Planning, build prompts, deployment and debugging guidance, README draft |
| OpenAI Codex | Code, tests, docs and fixes |
| Groq (in the product) | Wording support answers from order data |
 
My part: ran the Git commits and pushes, set up and configured the services, and checked the deployment. TODO: add what you reviewed or changed yourself.
 
