# FieldPulse FDE — Security

Threat model and controls.

## Reporting

Report suspected vulnerabilities privately to the repository owner via
GitHub (Security tab / private vulnerability reporting on
`Ashith-1326/FieldPulse-FDE`) — do not open a public issue with exploit
details, and never include real secrets, tokens, or another tenant's data
in a report. This is a student portfolio deployment on free-tier hosting:
best-effort fixes, no SLA or bounty. FieldPulse is a multi-tenant B2B SaaS control plane
(client environments, runbook/rollback state machine, incident triage, signed
evidence bundles, INR billing via Razorpay with Stripe secondary).

## Assets & adversaries

Credentials and sessions, tenant data (environments, deployments, incidents,
invoices), connector secrets, billing state, audit integrity. Adversaries:
credential stuffers, a malicious/compromised tenant user probing other tenants
(IDOR), SSRF via connector URLs, webhook replay/forgery, XSS token theft,
CSRF, and prompt-injection payloads embedded in telemetry/log/ticket text.

## Authentication & sessions

- Browser sessions are **HttpOnly, Secure, SameSite=Strict cookies** served
  same-origin through the Next.js `/api/*` rewrite proxy. No token is stored
  in `localStorage`/`sessionStorage` or held in JavaScript (grep-verified;
  the only localStorage use is the motion-intensity preference).
- Access JWT: 15 minutes, bound to a server-side session id (`sid`) checked
  on every request, so revocation is immediate. A Bearer copy is returned for
  non-browser API clients; the web app ignores it.
- Refresh: opaque 48-byte token, SHA-256 hash stored server-side, **rotated
  on every use**, scoped to `/api/v1/auth`. Reuse of a rotated/revoked token
  revokes the whole session family. `POST /auth/logout` revokes one session;
  `POST /auth/logout-all` revokes all of the user's sessions.
- Passwords: **Argon2id** (`argon2-cffi`, m=64MiB t=3 p=4). Legacy PBKDF2
  hashes verify once and are rehashed on login. Policy: ≥10 chars, local
  common-password denylist, no email-name substring. Optional HIBP
  k-anonymity breach check (`HIBP_CHECK=1`, only a 5-char SHA-1 prefix is
  sent; off by default).
- Login rate limiting: progressive backoff per sha256(IP|email) — lockouts
  from the 4th failure, doubling to a 15-minute cap; generic
  "invalid email or password" errors (no account enumeration in the message).
  The same backoff guards MFA challenge, TOTP enrollment verification, and
  MFA disable. On top of that, an in-memory per-IP fixed-window limiter
  (single free-tier instance) caps burst abuse: auth endpoints 120/min,
  billing checkout/order/verify 30/min, provider webhooks 120/min, ingest
  600/min, sweep/bundle/audit-verify 60/min (429 + `Retry-After`).
- Request bodies are capped at 512 KiB on the actual streamed bytes
  (chunked requests without `Content-Length` included), not just the header.
- **TOTP MFA** (RFC 6238): enroll/verify/disable in Settings, secret stored
  AES-256-GCM encrypted, 8 single-use recovery codes shown once and stored
  hashed, login challenge step (`mfa_required` + 5-minute challenge token).
- **Passkeys/WebAuthn: phase 2, not implemented.** No stub endpoints exist.
  TOTP + cookie sessions are the current MFA story; WebAuthn registration/
  assertion endpoints and UI are planned before any enterprise SSO claim.
- API keys: `fp_` prefix, SHA-256 hashed at rest, shown once, scoped
  (ingest/read/write), expiring (default 90 days), revocable (soft-revoke
  keeps the audit trail).

## Tenant isolation (IDOR)

- Every tenant query carries a mandatory `org_id` predicate; cross-tenant
  access returns **404** (existence is not leaked). Membership is re-checked
  per request; role comes from the membership row, never from token claims
  alone. Cross-tenant IDOR tests cover environments, runbooks, deployments,
  incidents, bundles, API keys, and rollback checkpoints.
- Postgres **RLS** (migration `0003`): `ENABLE` + `FORCE` row-level security
  with a `tenant_isolation` policy on every tenant table, keyed on
  `current_setting('app.org_id')`, which the API binds per transaction after
  authentication. Honest caveat: when `app.org_id` is unset (auth lookup,
  webhooks, seed, migrations) the policy is permissive so those flows work,
  and on Neon the app role owns the tables (hence `FORCE`). RLS is therefore
  defense-in-depth; application predicates are the primary control. Splitting
  a non-owner app role from a migration role would allow removing the
  permissive clause.

## Secrets at rest

- Connector credentials and TOTP secrets: **AES-256-GCM** envelope,
  `v1:<nonce>:<ciphertext>`, key from `CONNECTOR_ENCRYPTION_KEY` (base64 of
  32 bytes; generate with `openssl rand -base64 32`, set only in the host's
  env). API responses expose only a fixed mask. Rotation: decrypt with the
  old key, re-encrypt with the new key, bump the version prefix. Without the
  env key a dev key is derived from `JWT_SECRET` with a startup warning —
  never rely on that in production.
- Evidence bundles: Ed25519-signed manifests with SHA-256; audit log is
  **hash-chained** per org (`prev_hash`/`entry_hash`/`chain_seq`, assigned at
  flush) with `GET /audit/verify` recomputing the chain.

## SSRF

Connector URLs pass `app/ssrf.py`: https only (http only for localhost in
development), no embedded credentials, blocked hostnames (`localhost`,
`*.local`, `*.internal`, cloud metadata names), IP literals must be globally
routable (RFC1918/loopback/link-local/metadata/reserved denied). Hostnames
are DNS-resolved and every answer IP-checked before any outbound fetch, and
redirect hops must be revalidated (`validate_redirect_chain`). Config-time
creation checks scheme/host/literals without DNS (connectors may be
provisioned later; some resolvers wildcard-answer), because FieldPulse does
not fetch connector URLs today — any future fetch path must call
`validate_url(resolve=True)` first. That is a code-review invariant, tested
for the guard itself including a DNS-rebinding case.

## Webhooks, replay, idempotency

- Ingest (`/ingest/telemetry`, `/ingest/webhook`): API-key auth plus, when
  `INGEST_SIGNING_SECRET` is set, HMAC-SHA256 over `<timestamp>.<body>` with
  a **5-minute replay window** (`X-Timestamp` + `X-Signature`).
- Razorpay/Stripe webhooks: provider signature verification and idempotent
  processing via event/payment ledgers; payment activation is idempotent by
  payment id.
- Destructive/billing mutations require RBAC + explicit `confirm` (and a
  reason for non-owner approvers on deployment checkpoints) and support
  `Idempotency-Key` deduplication (deployment checkpoints, Razorpay orders)
  backed by a dedupe table.

## Prompt-injection boundary

**There is no LLM integration in FieldPulse.** All telemetry, webhook,
incident, and log text is untrusted data: it is sanitized before storage
(control characters stripped, length capped, instruction-like payloads
neutralized — `app/sanitize.py`), rendered as inert text by React, and never
concatenated into instructions. Tests prove injection payloads in incident/
telemetry text cannot change role, plan, or state. Policy for any future
copilot: suggestions are read-only drafts; rollbacks, key rotation, RBAC
changes, exports, and billing mutations always require authenticated
server-side RBAC + explicit human confirmation + idempotency keys, with
structured delimiters, schema-constrained outputs, allowlisted action enums,
and per-tenant retrieval isolation. Deterministic policy gates live outside
any model.

## Web hardening

- CSP without `unsafe-eval` (Next hydration requires inline scripts/styles;
  Razorpay checkout domains allowlisted for script/connect/frame), HSTS,
  `X-Frame-Options: DENY` + `frame-ancestors 'none'`, `nosniff`, referrer
  and permissions policies — on both the web app and the API.
- CSRF: SameSite=Strict cookies plus a required custom
  `X-FieldPulse-Client: web` header on cookie-authenticated mutations.
- Strict Pydantic validation (`extra="forbid"`) on every request body — no
  mass assignment of `role`/`org_id`/plan fields. Parameterized SQL only
  (SQLAlchemy; the single raw `SELECT 1` health check and the RLS
  `set_config` bind parameter are the exceptions).
- Log redaction filter strips API keys, JWTs, Razorpay keys, and
  password/secret/token values from log lines.

## Environment variables (secrets only in host env, never git/chat)

`JWT_SECRET`, `CONNECTOR_ENCRYPTION_KEY` (base64 32B), `DATABASE_URL`,
`INGEST_SIGNING_SECRET`, `BUNDLE_SIGNING_PRIVATE_KEY`, `RAZORPAY_*`,
`STRIPE_*`, `APP_URL`, `ENVIRONMENT=production`, `COOKIE_SECURE=true`,
`TRUST_PROXY=true` (Render), optional `HIBP_CHECK=1`. Web build-time:
`API_INTERNAL_URL` / `NEXT_PUBLIC_API_URL` (API origin for the rewrite proxy).

## Public sandbox

The seeded Sandbox Tenant demo login is public by design (owner role, sample
data, labelled `sandbox: true`). To stop a visitor locking recruiters out or
mutating shared state, sandbox orgs are blocked (403 `sandbox_restricted`)
from: MFA enroll/verify/disable, logout-all, member create/role-change/
remove, billing checkout/portal/order/verify and billing-profile edits, and
deleting seeded environments. Normal console flows (environments,
deployments, incidents, API keys, ingest) still work in the sandbox;
registering a real organization unlocks the blocked flows. Other sandbox
data can still be vandalised by visitors — treat it as ephemeral sample
data, never put real data in it.

## Honest limits

- WebAuthn/passkeys and OIDC SSO: not implemented (phase 2), no stubs.
- RLS permissive-when-unset caveat above; app predicates primary.
- Connector URLs are not fetched today; SSRF fetch-time revalidation is a
  guard + invariant, not yet exercised by a live fetch path.
- Razorpay/Stripe live flows need real keys; signature/idempotency logic is
  tested with mocked provider HTTP.
- Free-tier hosting sleeps when idle; Neon/Render are the current data plane.
