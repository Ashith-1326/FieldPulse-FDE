# Production audit — 2026-12-25

Zero-mercy audit: inspected, executed, fixed. Visual/browser checks UNVERIFIED (no browser in audit env).

## Defect table

| Severity | File/Route | Root cause | Fix | Verification |
|---|---|---|---|---|
| Critical | api deps.py | Ingest-scope key could mutate + mint write keys (privilege escalation) | Central scope gate: ingest→/ingest only, read→GET, mutations→write | test_ingest_key_cannot_escalate_or_read |
| Critical | billing webhooks | Secret unset → unsigned webhook accepted, plan activation | Fail closed 503, body cap | test_unsigned_razorpay_webhook_fails_closed |
| Critical | razorpay/verify | Signature didn't bind plan/org/amount (pay Starter, claim Enterprise) | Fetch order+payment, bind notes/status/amount, org-scoped idempotency | test_razorpay_verify_plan_binding |
| Critical | docker-compose web | Cookie proxy target localhost inside container → compose login dead | API_INTERNAL_URL=http://api:8000 build arg | static trace; docker UNVERIFIED |
| Critical | .env.example/compose | psycopg URL, driver not installed; localhost DB in container | postgresql:// + compose-forced service URLs | requirements/config read |
| High | billing/audit/api-keys | Viewer/API keys read GSTIN, audit, keys; write key could bill/rotate | Human owner/fde only; org_out drops GSTIN/phone | test_viewer_cannot_read_billing_audit_keys |
| High | auth MFA | Enroll silently disabled MFA; challenge no backoff | 409 if enabled; backoff ledger | test_mfa_enroll_while_enabled_and_challenge_backoff |
| High | config.py | Prod dev JWT secret fallback; localhost/`*` CORS with credentials | Prod requires JWT_SECRET ≥32; CORS stripped in prod | subprocess checks |
| High | validation all routers | Unbounded fields, limit=-1 unlimited, untyped ingest JSON, no body cap | Field caps, limit≥1, strict ingest parsing, 512KB cap | test_validation_caps_and_types |
| High | ingest quota | Telemetry quota displayed, never enforced | 402 plan_limit at quota | test_telemetry_quota_enforced |
| High | landing `/` | Fake random "live" telemetry ticker | Static honest copy | grep Math.random=0 |
| High | web all routes | No error/loading/not-found boundaries | Added root+app error/loading, not-found | build 14/14 pages |
| High | AppShell/api.ts | API-down treated as logout; refresh excluded /auth/me; raw TypeErrors | 401/403→login else retry UI; refresh allowlist; ApiError wrapping | tsc+build |
| High | GlobeCanvas | Reduced-motion blank after resize; rAF spun offscreen | Repaint static frame; loop stops hidden/offscreen | code; visual UNVERIFIED |
| High | compose env | Razorpay/encryption/session env missing → silently off | Full passthrough w/ safe defaults | env-completeness script [] |
| High | web .dockerignore | .env.local could inline NEXT_PUBLIC_* into bundle | .env* excluded | file read |
| Medium | deployments | State race, rollback clobbered version, promote overwrote drift | Atomic UPDATE claim, drift guard 409 | tests |
| Medium | refresh/quotas | Concurrent refresh, seat/env races, removed member sessions valid | Atomic claim, lock_org, session revoke | tests; races not load-tested |
| Medium | DELETE environment | FK children → 500 on Postgres | Tenant-scoped cascade | test |
| Medium | ssrf.py | Decimal/octal/hex IP encodings, localhost. accepted | Syntactic blocks | test_ssrf_numeric_encodings |
| Medium | sanitize/audit | Injection-pattern bypasses, raw free-text in audit/bundles | Expanded patterns, Cf strip, central sanitize | tests |
| Medium | main.py | Non-JSON 500, IntegrityError 500, docs in prod, readyz hang, log redaction gaps | JSON errors, 409 mapping, docs off prod, 2s timeouts, redaction | test_readyz_and_error_shape |
| Medium | sessions/keys/JWT | sid-less token, prefix collisions, exp-less JWT, chain fork, timing oracle | sid+expiry checks, 48-bit prefix+unique idx, require exp, advisory lock, dummy verify | tests + migration 0004 |
| Medium | web contrast | AA failures amber/emerald/rose/placeholder | Darkened tokens (≥4.76:1) | computed ratios |
| Medium | web hydration/drawers | matchMedia/Date.now first-render diffs; drawer state leak; ?open= stuck | Mount-gated, key={openId}, URL sync, Suspense fallback | tsc |
| Medium | web silent failures | Empty selects/palette, MFA false state, GST ×1.18 hardcoded, Razorpay script no timeout | Inline error+retry, rate from API, 15s timeout, disabled inputs | tsc |
| Medium | modal/drawer/responsive | No Escape/scroll-lock/aria-modal; 390px overflow segmented/header/tables | Fixed; overflow-x-auto, collapse <sm | code only, visual UNVERIFIED |
| Medium | compose ports/health | LAN-published dev DB/Redis; no healthchecks | 127.0.0.1 bind, HEALTHCHECKs, service_healthy | YAML parse; runtime UNVERIFIED |
| Medium | web Dockerfile | npm ci\|\|install masked lockfile drift | Strict npm ci | lockfile exists |
| Medium | docs | Claimed Render PG/KV, Stripe-first, stale env | Corrected to Neon/memory/Razorpay reality | cross-check render.yaml |
| Low | Stripe/crypto/db/lists | No timeout/idempotency, corrupt TOTP 500, SQLite FK off, unbounded lists | 20s timeout, idempotency key, fail-safe decrypt, pragmas, caps | full suite |
| Low | razorpay webhook | Attacker dedupe header replay; underpayment activated | Dedupe on signed ids; amount check | tests |
| Low | web misc | Progress stuck, clipboard silent, path injection bundle id, Invalid Date, logout swallow | Failsafes, encodeURIComponent, guards, banners | tsc/grep |
| Low | render.yaml | /login health, missing env, no autoDeploy | /api/health, vars, autoDeploy | assertion script |
| Low | .gitignore/.env.example | *.pem/*.key unignored; env template incomplete | Completed | check-ignore, completeness [] |

No-defect evidence: TODO/FIXME/console.log/@ts-ignore/any/empty handlers = 0; tokens not in web storage (motion pref only); secrets in git history (16 commits, pattern scan) = none; parameterized SQL only; 50 API paths auth-mapped, tenant predicates on resource queries; GPU-only animation; tables overflow-x-auto.

## Gates (exact)

- `cd tests && /tmp/fp-venv/bin/python -m pytest -q` → **38 passed** (baseline 28, +10 audit tests)
- `cd apps/web && npx tsc --noEmit` → exit 0 (strict)
- Lint → **none configured** (no eslint config/script; Next build lint no-op). Not added: would need new deps + rule tuning.
- `npm run build` → exit 0, 14/14 pages, `/` 159kB, `/app/*` 169–172kB First Load
- Empty DB: `alembic upgrade head` 0001→0004 exit 0; seed twice exit 0, counts stable (orgs1 users3 envs3 telemetry540 deployments4 incidents3 invoices2 audit4)
- YAML/env-completeness assertions render.yaml+compose → OK (free-only, no PORT, secrets sync:false)
- Docker: **not available** → image builds/compose up UNVERIFIED

## UNVERIFIED

Visual/responsive 1440/1280/390; live Razorpay/Stripe; Postgres-only paths (RLS, advisory lock, FOR UPDATE, FK cascade — SQLite tested); true concurrent races (atomic claims implemented, not load-tested); alembic downgrade; Render blueprint validation; compose runtime; worker sweep on Render free (no worker — manual/external cron).

Residual risks: SSRF fetch path doesn't exist yet (future fetch must validate resolve=True + pin IP); RLS permissive when org unset by design, app predicates primary; landing PLANS hardcoded (drift risk, no public plans endpoint); Stripe checkout/portal + /audit/verify + /telemetry have no web UI; audit list no offset pager; modal/drawer no focus trap; demo credentials public by design (sandbox).

## Manual actions

1. Render env: set CONNECTOR_ENCRYPTION_KEY (`openssl rand -base64 32`), BUNDLE_SIGNING_PRIVATE_KEY, RAZORPAY_* + webhook secret (webhooks 503 until set — intended), verify JWT_SECRET ≥32 chars (prod now refuses shorter — check before deploy or service crash-loops; don't paste values in chat).
2. Confirm DATABASE_URL = Neon postgresql:// direct (non-pooled); blank crash-loops, unset = ephemeral SQLite.
3. After deploy: confirm web healthy on /api/health, demo login works, viewer 403 on billing/audit is expected.
4. Verify Docker/compose on a machine with Docker; screenshot routes at desktop/mobile.
5. Optional: set DEMO_PASSWORD / rotate demo account before any real customer data; align Neon region with Render oregon.
