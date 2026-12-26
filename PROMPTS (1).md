# Codex prompts: paste one at a time, in order

Put AGENTS.md in the root of your new public repo first. Codex reads it automatically.
You do every commit and push. Codex gives you the commands after each phase.
Start a fresh Codex chat for each phase to keep context (and usage) small.
Reasoning: medium by default, high for Phase 3 only.

## Phase 0+1: foundation and auth
Read AGENTS.md. Build the foundation: project setup, Docker Compose, .env.example, .gitignore, ALL database
migrations for every module (so later phases rarely change schema), error handling, validation, JWT auth with
roles, register/login, demo seed, POST /api/eval/actors, /health (no DB call), /docs, Dockerfile.
Create PROGRESS.md. Test auth, roles, error shape and eval actors. Then give me exact local run commands.

## Phase 1D: first deployment (run right after Phase 0+1)
Read AGENTS.md and PROGRESS.md. Deploy what exists as described under "Deployment is your job". First tell me
which accounts, keys and GitHub steps you need from me. Then verify the live URL.

## Phase 2: orders and payments
Read AGENTS.md and PROGRESS.md. Build order creation with idempotency, GET order, state machine with role and
cancellation rules, and the signed payment webhook. Test illegal transitions, parallel same-key creation,
forged, stale and duplicate webhooks, wrong amount.

## Phase 3: locations and dispatch (reasoning: HIGH)
Read AGENTS.md and PROGRESS.md. Build location ingestion, offline detection, the offers endpoints, dispatch
worker, expiry and recovery sweeper exactly as specified. Before coding, list the race conditions in at most
10 lines. Write integration tests against real Postgres and Redis: parallel dispatch of one order, parallel
accept, accept after expiry, expiry racing accept, cancel racing accept, capacity never exceeded, Redis
flushed mid-run. Run them 5 times in a row; all runs must pass.

## Phase 4: tracking and ETA
Read AGENTS.md and PROGRESS.md. Build SSE tracking and ETA. Add an end-to-end test: create, pay, accept,
ready, offer, accept, pings, picked up, delivered, asserting the SSE events received.

## Phase 5: AI support
Read AGENTS.md and PROGRESS.md. Build POST /api/support/ask, delay classification and the admin delays
endpoint. Test with a mocked LLM: no key, timeout, model inventing a status, another customer's order.

## Phase 6: simulator and load
Read AGENTS.md and PROGRESS.md. Write scripts/simulate.ts taking BASE_URL: 100 riders moving and pinging every
5s, 300 orders over 2 minutes, paid, accepted, readied, offers accepted (some ignored or accepted late),
delivered. Also support 200 orders. At the end verify through the API that no order had two riders and no rider
exceeded capacity, and print offer latency p50/p95 and unassigned count. Run it and fix what fails.

## Phase 7: bonus
Read AGENTS.md and PROGRESS.md. Add rate limiting, then batching, with tests. Re-run all tests and simulator.

## Phase 8: audit and docs
Read AGENTS.md. Act as a strict grader. Check every item of the required contract and M1-M7 against the code,
list gaps, fix them. Scan the files AND git history for secrets. Write README.md and ARCHITECTURE.md from the
actual code. Finally list 10 likely walkthrough questions with answers pointing to file and function names.

## Phase 9: final deployment check
Read AGENTS.md and PROGRESS.md. Ask me to push the latest code, confirm the live service runs it, run every
live check and scripts/simulate.ts against the live URL (keep within free-plan limits), and fix failures.

After Phases 2 to 8: push, then ask Codex: "Check the live deploy and fix any failure."

## Error prompt (use when something breaks)
Read PROGRESS.md. This failed: <paste command and full error>. Find the root cause, make the smallest fix,
add a test if it is a logic bug, run it, and tell me the cause in 3 lines. Do not refactor anything else.

## If usage is running low
Stop. Update PROGRESS.md with the exact next step, then give me the commit commands.
