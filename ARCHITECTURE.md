# Architecture
 
One deployable Node.js service (API, dispatch worker and SSE gateway) with separate modules, backed by PostgreSQL and Redis.
 
## System diagram
```mermaid
flowchart LR
  C[Customer] -->|orders, support| API[HTTP API]
  R[Restaurant] -->|status| API
  D[Rider] -->|pings, accept| API
  P[Payment provider] -->|signed webhook| API
  API -->|transactions| PG[(PostgreSQL)]
  API -->|GEOADD, last seen| RD[(Redis)]
  API -->|enqueue| Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W -->|nearest riders| RD
  W -->|lock and offer| PG
  API -->|SSE| C
  API -->|tool calls| LLM[Groq LLM]
```
 
**Principle:** PostgreSQL decides who gets an order. Redis only finds candidates and carries jobs, so stale Redis data cannot assign an order by itself.
 
## Order lifecycle
```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant, after payment
  ACCEPTED --> READY
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED: restaurant or admin
  PICKED_UP --> CANCELLED: admin
```
 
## Data model
```mermaid
erDiagram
  CUSTOMER ||--o{ ORDER : places
  RESTAURANT ||--o{ ORDER : receives
  RIDER |o--o{ ORDER : delivers
  ORDER ||--o{ OFFER : has
  RIDER ||--o{ OFFER : receives
  ORDER ||--o{ ORDER_EVENT : logs
```
 
| Data | Key rules |
|---|---|
| Order | status, payment status, total, assigned rider |
| Offer | PENDING, ACCEPTED, EXPIRED or CANCELLED, with expiry time |
| Rider | capacity and load, where `0 <= load <= capacity` |
| Idempotency key | unique per customer, stored with a request hash |
| Payment event | unique event id |
 
## Dispatch
1. Marking an order `READY` commits first, then queues a job.
2. The worker ranks nearby online riders from Redis.
3. In one transaction it locks the order, reserves rider capacity and creates an offer valid for 30 seconds.
4. On acceptance the rider is assigned. On expiry the capacity is released and the next rider is tried.
 
### How is double assignment prevented?
- The order row is locked, so parallel workers act on one order in turn.
- A partial unique index allows only one pending or accepted offer per order.
- Capacity is reserved with a conditional update (`load < capacity`), counting pending offers.
 
### What if a rider accepts after the timeout?
Acceptance requires the offer to be pending and unexpired by database time. A late request gets `409 OFFER_EXPIRED`, even if the expiry job has not run yet.
 
### How do location writes scale?
A ping updates a Redis geo index and a last-seen set, with no PostgreSQL write. Riders silent for 60 seconds are treated as offline. For example, 1,000 active riders pinging every 5 seconds is 200 pings per second.
 
At 50,000 orders a day the average is under 1 order per second. Peaks will be higher and need load testing.
 
## Live tracking and ETA
SSE sends a snapshot, then status and location updates. ETA is estimated from straight-line distance, a road factor and an assumed speed.
 
## AI support
The server reads order data scoped to the caller. The returned status comes from the database, not from model text. If the LLM is unavailable, a rule-based answer is returned.
 
## Trade-offs
| Choice | Benefit | Cost |
|---|---|---|
| Single deployable | Simple to run and debug | API and worker scale together |
| Row locks in PostgreSQL | Strong assignment guarantees | Contention on busy riders |
| Redis for locations | Cheap, fast writes | Positions can be lost on restart |
| SSE over WebSocket | Simple one-way updates | No client messages on the stream |
| Estimated ETA | No paid map service | Ignores roads and traffic |
| Free hosting | No cost | Cold starts and limited capacity |
 
## Limits and next steps
- The target load (100 riders, 300 orders in 2 minutes) is untested.
- Race test coverage is partial.
- Next: split the worker from the API, batch orders and use road-based ETAs.
 
