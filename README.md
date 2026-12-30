# FieldPulse FDE

![FieldPulse](docs/cover.svg)

**Live demo:** [https://fieldpulse-web.onrender.com](https://fieldpulse-web.onrender.com) (free tier — first load may take ~50s to wake) · **License:** MIT · ⭐ Star this repo if you find it useful — it genuinely helps.


FieldPulse is a multi-tenant console for forward-deployed engineers who ship
and babysit software inside client environments. It tracks client
environments, ingests telemetry and alert webhooks, runs deployments through
an approval-gated state machine (`DRAFT → VERIFYING → PROMOTED`, with
rollback and audit), raises incidents from drift, and produces
Ed25519-signed evidence bundles for every deployment. Billing is
plan-gated (starter / growth / enterprise) via Razorpay (UPI/cards/netbanking, ₹ INR + GST); Stripe optional secondary.

The locked API contract lives in
[`packages/contracts/CONTRACTS.md`](packages/contracts/CONTRACTS.md); the
tests in `tests/` are written against that contract.

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        WEB[Next.js web console<br/>apps/web]
        AGENT[Client env agents /<br/>alert webhooks]
        RZP[Razorpay UPI]
    end
    subgraph FieldPulse
        API[FastAPI service<br/>apps/api<br/>/api/v1]
        DB[(Postgres<br/>tenants, deployments,<br/>audit, bundles)]
        REDIS[(Redis<br/>cache / rate limits)]
        WORKER[Optional worker<br/>drift sweep]
    end
    WEB -->|same-origin /api rewrite, HttpOnly cookie session| API
    AGENT -->|X-API-Key + optional HMAC| API
    RZP -->|signed webhooks| API
    API --> DB
    API --> REDIS
    WORKER --> DB
    WORKER --> REDIS
```

- **apps/api** — FastAPI. JWT auth (org + role in token) and scoped API keys
  (`fp_...`, ingest/read/write). Roles: `owner`, `fde`, `client_admin`
  (write), `viewer` (read-only). Destructive, billing, and approval actions
  require `owner`/`fde` and an explicit `confirm=true` + reason. Every
  mutation is audit-logged; every tenant query is org-scoped.
- **apps/web** — Next.js console. Browser calls are same-origin
  (`/api/v1/...`, HttpOnly cookie session); the web server rewrites them
  to `API_INTERNAL_URL` (build-time variable; `NEXT_PUBLIC_API_URL` is
  only the legacy fallback for that rewrite target).
- **Postgres** — system of record. **Redis** — cache/rate-limiting; the API
  degrades to in-memory when `REDIS_URL` is `memory://` or unset
  (`/readyz` reports `redis: "memory"`).
- **Worker** (optional, compose profile only) — periodic drift sweep:
  stale heartbeats / burn-rate breaches open deduped incidents. On the free
  Render tier there is no worker; trigger `POST /api/v1/incidents/sweep`
  manually or from an external cron.

Deployment state machine:

```mermaid
stateDiagram-v2
    DRAFT --> VERIFYING: verify (confirm + reason)
    VERIFYING --> PROMOTED: promote (confirm + reason)
    VERIFYING --> ROLLED_BACK: rollback
    PROMOTED --> ROLLED_BACK: rollback (restores from_version)
    PROMOTED --> AUDITED: audit
    ROLLED_BACK --> AUDITED: audit
```

Invalid transitions return `409 {code: "invalid_transition"}`. Creating a
deployment computes a dry-run diff (current vs desired) before anything is
approved. Evidence bundles hash the deployment manifest (SHA-256) and sign
it with Ed25519; `POST /bundles/{id}/verify` re-checks both.

## Quick start (docker compose)

```bash
cp .env.example .env        # optional; defaults work locally
docker compose up --build
```

- Web: http://localhost:3000
- API: http://localhost:8000 — health at `/healthz`, contract base `/api/v1`
- Optional worker: `docker compose --profile worker up worker`

The API migrates and seeds on boot. Demo login (seeded sandbox tenant):

- Email: `demo@fieldpulse.dev`
- Password: `fieldpulse-demo`
- Org: Sandbox Tenant (`sandbox`), role `owner`

## Quick start (manual, no Docker)

```bash
# API (Python 3.12+)
cd apps/api
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt        # or: pip install -e .
DATABASE_URL=sqlite:///./fieldpulse.db \
REDIS_URL=memory:// \
JWT_SECRET=dev-only-change-me \
CORS_ORIGINS=http://localhost:3000 \
uvicorn app.main:app --reload --port 8000

# Web (separate terminal)
cd apps/web
npm install
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev   # http://localhost:3000
```

SQLite + in-memory Redis is fine for local evaluation; use Postgres/Redis
(compose or Render) for anything shared.

## Tests

Contract tests run the real app in-process (httpx ASGITransport, throwaway
SQLite DB, in-memory Redis, no Razorpay keys):

```bash
pip install -r apps/api/requirements.txt -r tests/requirements-dev.txt
python -m pytest tests -q
```

Covered: auth register/login, viewer RBAC denial (403 on writes), tenant
isolation, deployment state machine (valid flow, 409 on invalid transition,
approval confirm required), dry-run diff, rollback restoring the previous
version, bundle sign/verify, telemetry + incident-webhook + Stripe-webhook
idempotency, plan gating (402), and billing 503 without Razorpay keys.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres URL (SQLite works locally) |
| `REDIS_URL` | no | Redis URL; `memory://`/unset = in-memory fallback |
| `JWT_SECRET` | yes | Signs access/refresh tokens |
| `CORS_ORIGINS` | yes | Comma-separated browser origins allowed to call the API |
| `PORT` | no | API listen port (default 8000; Render injects its own) |
| `API_INTERNAL_URL` | web build | API origin the web server rewrites `/api/*` to; baked in at build time (compose forces `http://api:8000`) |
| `NEXT_PUBLIC_API_URL` | web build | Legacy fallback for the rewrite target if `API_INTERNAL_URL` is unset; keep equal to it |
| `APP_URL` | yes (prod) | Public web origin; drives Secure cookies + CORS |
| `ENVIRONMENT` | prod | `production` on Render |
| `COOKIE_SECURE` / `TRUST_PROXY` / `HIBP_CHECK` | no | `true`/`true` on Render; never set `COOKIE_SECURE` empty (parses as false) |
| `JWT_ACCESS_MINUTES` / `JWT_REFRESH_DAYS` | no | Session lifetimes (15 / 30) |
| `CONNECTOR_ENCRYPTION_KEY` | prod | Base64 32-byte AES-GCM key for connector/TOTP secrets; unset = derived from `JWT_SECRET` (rotation then breaks decryption) |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` | billing | Razorpay (₹/UPI) checkout + webhook; without keys billing returns 503 |
| `SELLER_STATE_CODE` | billing | Seller state for CGST+SGST vs IGST (default `KA`) |
| `STRIPE_SECRET_KEY` | billing | Optional secondary (international cards); enables Stripe checkout/portal |
| `STRIPE_WEBHOOK_SECRET` | billing | Verifies Stripe webhook signatures |
| `STRIPE_PRICE_STARTER` / `_GROWTH` / `_ENTERPRISE` | billing | Stripe Price IDs per plan |
| `BUNDLE_SIGNING_PRIVATE_KEY` | recommended | Base64 raw 32-byte Ed25519 seed for bundle signatures; keep stable or old bundles stop verifying |
| `INGEST_SIGNING_SECRET` | no | If set, telemetry ingest requires `X-Signature` HMAC-SHA256 of the raw body |

See [`.env.example`](.env.example) for a copy-paste template. Never commit
real secrets.

## Sandbox honesty & limits

- The seeded **Sandbox Tenant** and demo account are sample data
  (`sandbox: true` in API responses). Demo environments, telemetry, and
  incidents are illustrative — no real client systems are connected, and
  "deployments" change FieldPulse's record of a version; they do not push
  code into a client environment unless a real connector is wired up.
- Invoices shown before Razorpay is configured are sandbox records, not real
  charges. Checkout/portal return `503 {code: "billing_not_configured"}`
  until Razorpay keys are set.
- Free-tier hosting (Render) sleeps when idle (~50s cold wake). The
  database is external Neon Postgres (the workspace's one free Render
  Postgres/Key Value are used by another project; Redis runs in
  `memory://` mode) — see [`docs/DEPLOY_RENDER.md`](docs/DEPLOY_RENDER.md).
  Treat the public demo as ephemeral: free-tier data can disappear.
- Without `BUNDLE_SIGNING_PRIVATE_KEY`, bundle signing uses an ephemeral
  per-boot key, so bundles signed before a restart will not verify after it.
- Plan quotas (seats, environments, telemetry events) are enforced on
  creation with `402 {code: "plan_limit"}`; telemetry overage is reported in
  usage, not hard-blocked at ingest.
- This is a portfolio-grade build: no SOC 2, no HA, no backups beyond what
  the host provides. The threat model in
  [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) states what is and is not
  defended.

## Docs

- [`docs/DEPLOY_RENDER.md`](docs/DEPLOY_RENDER.md) — free-tier Render deploy
- [`docs/QA_SCRIPT.md`](docs/QA_SCRIPT.md) — manual QA walkthrough
- [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) — security model & gaps
- [`packages/contracts/CONTRACTS.md`](packages/contracts/CONTRACTS.md) — API contract


## India billing (₹ / Razorpay / GST)
- Plans: Starter ₹4,999/mo, Growth ₹19,999/mo, Enterprise ₹79,999/mo, excl. 18% GST.
  Amounts stored/charged in paise; invoices show CGST+SGST (intra-state) or IGST.
- Razorpay test mode: Dashboard → Settings → API Keys → generate test keys;
  set `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` in Render env (never git/chat).
- Webhook: Dashboard → Settings → Webhooks → URL
  `https://fieldpulse-api.onrender.com/api/v1/billing/razorpay/webhook`,
  events `payment.captured`, `order.paid`; put its secret in `RAZORPAY_WEBHOOK_SECRET`.
- UPI test flow: Billing → Pay with UPI / Razorpay → checkout → UPI →
  test VPA `success@razorpay` (failure: `failure@razorpay`) → plan activates,
  GST invoice appears. Times display in IST; numbers use en-IN grouping.


## Roadmap

- [ ] WebAuthn/passkey sign-in
- [ ] Real connector integrations
- [ ] Deployment approval analytics

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Good first issues are labelled as such.

## License

MIT — see [LICENSE](LICENSE).
