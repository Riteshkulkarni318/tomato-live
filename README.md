# Tomato Live

Fastify backend for dispatch and live order tracking. Phase 0+1 currently provides health, OpenAPI documentation, JWT authentication, demo data, and evaluator actors.

## Development setup

Create `.env` from `.env.example` and set `DATABASE_URL` and `REDIS_URL` to dedicated cloud **development** instances. Never use production URLs for local work, migrations, seed data, or tests.

```powershell
npm install
Copy-Item .env.example .env
# edit .env with development-only cloud connection strings and secure local secrets
npm run migrate
npm run seed
npm run dev
```

Open `http://localhost:3000/docs`; `GET /health` is dependency-free.

## Auth endpoints

`POST /api/auth/register` accepts `{ "email", "password", "role" }`, where role is `customer`, `restaurant`, or `rider`; unknown keys are ignored and public registration cannot make admins. `POST /api/auth/login` accepts `{ "email", "password" }`.

Demo logins are `demo-{admin,customer,restaurant,rider}@tomato.local`, using the matching password environment variables.

## Evaluation actors

When `ENABLE_EVAL=true`, `POST /api/eval/actors` accepts:

```json
{"riders":2,"restaurants":1,"customers":2,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

It returns seven-day JWTs. This endpoint is intended for evaluator/development use only.

## Orders and payments

All order endpoints require `Authorization: Bearer <token>`. Create an order as a customer and supply a unique `Idempotency-Key`:

```json
POST /api/orders
{"restaurant_id":"<restaurant UUID>","items":[{"name":"Tomatoes","price":150}],"delivery_location":{"lat":12.97,"lng":77.59}}
```

Only `restaurant_id` is required. `restaurantId`, `delivery`, `drop`, and `location` are accepted aliases; unknown fields are ignored. `POST /api/orders/:id/status` accepts `{ "status": "ACCEPTED" }` case-insensitively. Payments must be received before a restaurant can accept an order.

`POST /api/payments/webhook` is public but requires `X-Signature: t=<unix-seconds>,v1=<hmac>`. The HMAC is SHA-256 over `<timestamp>.<raw request body>` using `WEBHOOK_SECRET`; only `payment.succeeded` events with `{ "id", "type", "data": { "order_id", "amount" } }` are accepted.
