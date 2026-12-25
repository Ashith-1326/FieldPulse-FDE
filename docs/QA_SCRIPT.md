# FieldPulse FDE — Manual QA Script

Run against a local compose stack (`docker compose up --build`,
web http://localhost:3000, API http://localhost:8000) or the Render deploy
(substitute the `*.onrender.com` URLs; expect a ~50s cold wake first).
Automated equivalents live in `tests/` — this script covers what a human
should eyeball in the UI. Check each box; note the build/commit tested.

Setup: sign in as the seeded demo owner
`demo@fieldpulse.dev` / `fieldpulse-demo` (Sandbox Tenant), or register a
fresh org to test from a clean state. API examples assume
`API=http://localhost:8000/api/v1` and `TOKEN=<access_token>`.

## 1. Auth & RBAC denial

- [ ] Register a new org → lands on overview; `GET /auth/me` shows role `owner`.
- [ ] Log out, log in with a wrong password → rejected, no token issued.
- [ ] As owner, add a member with role `viewer` (Members page or
      `POST /members {email,password,role:"viewer"}`).
- [ ] Sign in as the viewer: environments/incidents/deployments are visible,
      but create/edit/delete controls are absent or disabled.
- [ ] Force the issue via API: `POST /environments` and `POST /incidents`
      with the viewer's token both return **403**. Reads return 200.
- [ ] As viewer, attempt a deployment verify/promote → **403** (approve
      actions are owner/fde only).
- [ ] Register a second org; with its token, `GET /environments/{id}` for an
      environment from the first org returns **404** (not the data), and it
      does not appear in the second org's list. Tenant isolation holds.

## 2. Deployment lifecycle & rollback

- [ ] Create an environment (current version `1.0.0`) and a runbook with
      check/deploy/verify/notify steps.
- [ ] Create a deployment to `2.0.0` → state `DRAFT`, and a dry-run diff is
      shown (version `1.0.0 → 2.0.0` plus any config changes).
- [ ] Click promote directly from DRAFT (or `POST .../promote`) →
      **409 `invalid_transition`**, state unchanged.
- [ ] Verify **without** ticking confirm / without a reason → rejected,
      state still `DRAFT`. Verify with confirm + reason → `VERIFYING`, and
      the approver + reason are recorded.
- [ ] Promote with confirm + reason → `PROMOTED`; environment's current
      version now reads `2.0.0`.
- [ ] Roll back with confirm + reason → `ROLLED_BACK`; environment's
      current version is restored to `1.0.0`.
- [ ] Audit the deployment → `AUDITED`; the transition history lists every
      step with actor, reason, and timestamp. Further transitions → 409.
- [ ] Generate an evidence bundle for the deployment; open it, then
      `POST /bundles/{id}/verify` → `valid`, `sha256_matches`, and
      `signature_valid` are all true. Download returns the JSON manifest.

## 3. Ingest & incidents

- [ ] Create an API key with `ingest` scope; copy it (shown once — confirm
      the keys list afterwards shows only prefix/scopes, never the secret).
- [ ] `POST /ingest/telemetry` with `X-API-Key` and a fresh `event_id` →
      accepted. Send the **same** payload again → `duplicate: true`, and
      `GET /telemetry?environment_id=...` shows exactly one event.
- [ ] Same request with no key / a bogus key → **401/403**.
- [ ] If `INGEST_SIGNING_SECRET` is set: unsigned telemetry is rejected;
      correctly HMAC-signed (`X-Signature`) telemetry is accepted.
- [ ] `POST /ingest/webhook` twice with the same `event_id` → exactly one
      incident is created; second response reports the duplicate.
- [ ] Acknowledge then resolve the incident in the UI; assignee/status
      changes persist and appear in the audit log.
- [ ] Stop heartbeats for a production environment (or backdate one) and
      `POST /incidents/sweep` → a drift incident is created once; running
      sweep again does not create a duplicate open incident.

## 4. Billing & plan gating

Without Stripe keys (default demo):

- [ ] Billing page shows current plan, usage vs quotas, and the plan table;
      `billing_configured` is false.
- [ ] Checkout and portal actions surface a clear "billing not configured"
      state; API returns **503 `billing_not_configured`** (not a 500).
- [ ] On starter, create environments until the quota is hit → next create
      returns **402 `plan_limit`** with a readable message in the UI.
      Same for inviting members past the seat quota.

With Stripe test keys configured (see `docs/DEPLOY_RENDER.md`):

- [ ] Checkout for growth with confirm → redirects to Stripe Checkout;
      pay with `4242 4242 4242 4242`.
- [ ] Return to the app: plan shows growth, quotas increased, invoice
      appears. (If it lags, check the webhook delivery in Stripe.)
- [ ] Replay the same webhook event from the Stripe dashboard → API
      responds `duplicate: true`; plan/invoices unchanged (idempotency).
- [ ] Portal action opens the Stripe billing portal; cancelling there
      reflects back in FieldPulse after the webhook lands.
- [ ] Checkout/portal **without** `confirm=true` is rejected; a viewer
      cannot start checkout at all (403).

## 5. Audit export

- [ ] Perform a few mutations (create env, promote, rollback, member role
      change, API key create/delete).
- [ ] `GET /audit?limit=100` (and the Audit UI) shows each action with
      actor email, entity type/id, detail, and timestamp, newest first.
- [ ] Filter by `entity_type=deployment` → only deployment entries.
- [ ] Export/copy the audit JSON and confirm it contains no secrets: no
      API key values, no connector secrets (masked only), no tokens.
- [ ] Confirm destructive actions required confirmation: deleting an
      environment/member/API key without `?confirm=true` is rejected;
      with it, the deletion succeeds and is audit-logged.

## 6. Health & resilience spot-checks

- [ ] `GET /healthz` → `status: ok`. `GET /readyz` → db `ok`, redis `ok`
      (or `memory` when running without Redis).
- [ ] Overview numbers (env health counts, open incidents, usage quotas,
      telemetry series) match the underlying lists.
- [ ] Restart the API: data persists (Postgres), demo seed does not
      duplicate, and — if `BUNDLE_SIGNING_PRIVATE_KEY` is set — previously
      signed bundles still verify.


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


## Security / auth QA

1. Sign in: browser devtools -> Application -> Cookies shows `fp_access` and
   `fp_refresh`, both HttpOnly + SameSite=Strict; localStorage holds no token
   (only the motion preference).
2. Wait 15+ min (or delete `fp_access`): next action silently refreshes once
   and retries; replaying an old `fp_refresh` value returns 401 and kills
   the session family.
3. Settings -> Account security: set up authenticator MFA, save recovery
   codes, sign out, sign in -> MFA challenge appears; a recovery code works
   once. "Sign out everywhere" revokes all sessions.
4. Six wrong-password logins trigger 429 backoff.
5. Create an environment with connector endpoint `https://169.254.169.254/`
   -> 422 ssrf_blocked. Connector secret displays only as a mask.
6. Audit page / `GET /api/v1/audit/verify` -> `valid: true`.
