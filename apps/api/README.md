# FieldPulse FDE API

FastAPI + SQLAlchemy 2 async + Alembic + Pydantic v2. Implements
`packages/contracts/CONTRACTS.md` exactly under `/api/v1` (health also at `/healthz`, `/readyz`).

## Run locally
```bash
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
DATABASE_URL=sqlite+aiosqlite:///./fieldpulse.db .venv/bin/alembic upgrade head
DATABASE_URL=sqlite+aiosqlite:///./fieldpulse.db .venv/bin/python -m app.seed
.venv/bin/uvicorn app.main:app --port 8000
```
Seed (idempotent): org **Sandbox Tenant** (`sandbox=true`, disclosed sample data),
`demo@fieldpulse.dev` / `fieldpulse-demo` (owner), plus fde/viewer demo users,
3 environments, ~200 telemetry events over 7 days, 2 runbooks, deployments in
PROMOTED / ROLLED_BACK / DRAFT / VERIFYING, incidents, 2 sandbox invoices, audit logs.

## Env vars
See repo-root `.env.example` for the full annotated list. In short:
`DATABASE_URL` (sqlite+aiosqlite local; `postgres://`/`postgresql://`
normalized to asyncpg — `postgresql+psycopg://` does NOT work),
`REDIS_URL` (`memory://` supported, readyz reports `memory`), `JWT_SECRET`,
`JWT_ACCESS_MINUTES`/`JWT_REFRESH_DAYS`, `CORS_ORIGINS` (extra origins;
localhost:3000 + `APP_URL` always allowed), `APP_URL`, `ENVIRONMENT`,
`COOKIE_SECURE` (never empty — empty parses as false), `TRUST_PROXY`,
`HIBP_CHECK`, `CONNECTOR_ENCRYPTION_KEY` (base64 32B; unset = derived from
`JWT_SECRET`), `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`/`RAZORPAY_WEBHOOK_SECRET`
+ `SELLER_STATE_CODE` (primary ₹ billing), `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER|GROWTH|ENTERPRISE` (optional
secondary), `BUNDLE_SIGNING_PRIVATE_KEY` (base64 raw 32-byte Ed25519 seed;
ephemeral key + warning if unset), `INGEST_SIGNING_SECRET` (if set, ingest
requires `X-Timestamp` + `X-Signature` hex HMAC-SHA256 of
`"<timestamp>.<raw body>"`), `PORT` (platform-injected on Render).

## Notes
- Auth: JWT access+refresh (org+role claims) or `X-API-Key: fp_...` (sha256-hashed at rest, scopes ingest/read/write).
- RBAC: viewer read-only; owner/fde approve deployments + billing + deletes; owner manages members.
  Approval checkpoints require `confirm=true`; non-owner approvers must also give a `reason`.
- Plan gating: environment/member creation over quota -> `402 {code:"plan_limit"}`.
- Billing without Razorpay (primary) or Stripe keys -> `503 {code:"billing_not_configured"}`;
  webhooks are signature-verified when their secrets are set and idempotent on event id.
- SLA uptime/burn computed from telemetry error rate vs target (7d window).
- Docker CMD: `alembic upgrade head && python -m app.seed && uvicorn ... --port ${PORT:-8000}`.
