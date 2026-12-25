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
`DATABASE_URL` (sqlite+aiosqlite local; `postgres://` normalized to asyncpg),
`REDIS_URL` (`memory://` supported, readyz reports `memory`), `JWT_SECRET`,
`CORS_ORIGINS` (comma list, localhost:3000 always allowed), `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER|GROWTH|ENTERPRISE`,
`BUNDLE_SIGNING_PRIVATE_KEY` (base64 raw 32-byte Ed25519 seed; ephemeral key +
warning if unset — bundles store their public key so verify survives restarts),
`INGEST_SIGNING_SECRET` (if set, ingest requires `X-Signature` hex HMAC-SHA256 of raw body),
`APP_URL` (Stripe redirect base), `PORT`.

## Notes
- Auth: JWT access+refresh (org+role claims) or `X-API-Key: fp_...` (sha256-hashed at rest, scopes ingest/read/write).
- RBAC: viewer read-only; owner/fde approve deployments + billing + deletes; owner manages members.
  Approval checkpoints require `confirm=true`; non-owner approvers must also give a `reason`.
- Plan gating: environment/member creation over quota -> `402 {code:"plan_limit"}`.
- Billing without Stripe keys -> `503 {code:"billing_not_configured"}`; webhook is
  signature-verified when `STRIPE_WEBHOOK_SECRET` is set and idempotent on event id.
- SLA uptime/burn computed from telemetry error rate vs target (7d window).
- Docker CMD: `alembic upgrade head && python -m app.seed && uvicorn ... --port ${PORT:-8000}`.
