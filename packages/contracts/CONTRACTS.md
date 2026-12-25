# FieldPulse FDE — Shared Contracts (locked)

Base API: `/api/v1`. JSON. Errors: `{detail: string, code?: string}` with proper HTTP status.
Auth: `Authorization: Bearer <jwt>` or `X-API-Key: fp_...`. Org scope: JWT carries org_id+role; API key carries org_id+scopes.
Roles: `owner | fde | client_admin | viewer`. Write roles: owner/fde/client_admin (viewer read-only).
Destructive/billing/approve roles: owner/fde.

## Auth
- POST /auth/register {email,password,org_name} -> {access_token,refresh_token,user,org}
- POST /auth/login {email,password,org_slug?} -> same
- POST /auth/refresh {refresh_token} -> {access_token,refresh_token}
- GET /auth/me -> {user,org,role}

## Overview
- GET /overview -> {environments:{total,healthy,degraded,down}, deployments:{total,promoted,rolled_back,in_flight}, incidents:{open,sev1,sev2}, sla:{avg_uptime_pct,worst_burn_rate}, usage:{seats,seat_quota,environments,environment_quota,telemetry_events,telemetry_quota,plan}, recent_deployments:[Deployment], recent_incidents:[Incident], telemetry_series:[{ts,events,errors,avg_latency_ms}], sandbox:boolean}

## Environments
Environment: {id,name,client_name,kind:staging|production,connector_type,connector_endpoint,connector_secret_masked,current_version,desired_version,status:healthy|degraded|down|unknown,last_heartbeat_at,sla_target_pct,uptime_pct,burn_rate,created_at}
- GET /environments -> [Environment]
- POST /environments {name,client_name,kind,connector_type,connector_endpoint,connector_secret?,sla_target_pct,current_version} (plan-gated)
- GET /environments/{id} -> Environment + {telemetry_series:[...], recent_events:[TelemetryEvent]}
- PATCH /environments/{id} {name?,desired_version?,sla_target_pct?,connector_endpoint?}
- DELETE /environments/{id} (owner/fde, ?confirm=true required)

## Telemetry / Ingest
TelemetryEvent: {id,environment_id,kind:heartbeat|metric|error|deploy,latency_ms,error:boolean,message,received_at,event_id}
- POST /ingest/telemetry (API key scope ingest; optional header X-Signature: hex HMAC-SHA256 of raw body with INGEST_SIGNING_SECRET if set) {event_id,environment_id,kind,latency_ms?,error?,message?,version?} -> {accepted,duplicate,environment_status,incident_created?} idempotent on event_id per org.
- POST /ingest/webhook (API key) {event_id,source,severity,title,environment_id?,detail?} -> creates incident, idempotent.
- GET /telemetry?environment_id=&limit= -> [TelemetryEvent]

## Runbooks & Deployments
Runbook: {id,name,description,steps:[{order,title,kind:check|deploy|verify|notify,command?}],created_at}
Deployment: {id,environment_id,environment_name,runbook_id,runbook_name,from_version,to_version,state:DRAFT|VERIFYING|PROMOTED|ROLLED_BACK|AUDITED|FAILED,created_by,approved_by,approval_reason,dry_run_diff:[{field,current,desired,change}],transitions:[{from_state,to_state,actor,reason,at}],created_at,updated_at}
- GET/POST /runbooks ; GET /runbooks/{id}
- GET /deployments?environment_id=&state= ; GET /deployments/{id}
- POST /deployments {environment_id,runbook_id,to_version} -> DRAFT with dry_run_diff computed
- POST /deployments/{id}/dry-run -> recompute diff (DRAFT only)
- POST /deployments/{id}/verify {confirm,reason} DRAFT->VERIFYING (approval checkpoint: confirm=true+reason required for non-owner; owner/fde may approve)
- POST /deployments/{id}/promote {confirm,reason} VERIFYING->PROMOTED (env current_version=to_version; previous promoted recorded)
- POST /deployments/{id}/rollback {confirm,reason} PROMOTED|VERIFYING->ROLLED_BACK (env version restored to from_version)
- POST /deployments/{id}/audit {confirm,reason} PROMOTED|ROLLED_BACK->AUDITED
- Invalid transition -> 409 {code:"invalid_transition"}

## Incidents
Incident: {id,environment_id,environment_name,severity:sev1|sev2|sev3|sev4,source:webhook|api|drift|manual,title,detail,status:open|acknowledged|resolved,assignee_id,assignee_email,sla_deadline_at,created_at,acknowledged_at,resolved_at}
- GET /incidents?status=&severity=&environment_id=
- POST /incidents {environment_id?,severity,title,detail}
- PATCH /incidents/{id} {status?,assignee_id?} audit logged
- POST /incidents/sweep -> drift detection: stale heartbeat (>10m prod) / burn_rate>2 creates incidents (deduped open per env+source) -> {created:[Incident]}

## Billing
Plan: {key:starter|growth|enterprise,name,price_inr_month,price_paise,currency:INR,gst_rate_pct,seats,environments,telemetry_events}
- GET /billing -> {plan,subscription:{status,current_period_end,stripe_customer_id?},usage:{...quotas,overage},plans:[Plan],invoices:[Invoice],billing_configured:boolean}
Invoice: {id,number,amount_paise,currency,subtotal_paise,gst_paise,cgst_paise,sgst_paise,igst_paise,gstin?,provider,status:paid|open|void,period_start,period_end,sandbox:boolean,hosted_url?}
- POST /billing/checkout {plan,confirm:true} -> {url} or 503 {code:"billing_not_configured"}
- POST /billing/portal {confirm:true} -> {url} or 503
- POST /billing/webhook (Stripe signature verify if STRIPE_WEBHOOK_SECRET; idempotent event id) -> {received,duplicate}
Plan gating: create environment/member over quota -> 402 {code:"plan_limit"}

## Members & API keys
- GET /members -> [{user_id,email,role,created_at}]
- POST /members {email,password,role} (owner; seat-gated) ; PATCH /members/{user_id} {role}; DELETE /members/{user_id}?confirm=true
- GET /api-keys -> [{id,name,scopes,prefix,created_at,last_used_at}] (never secret)
- POST /api-keys {name,scopes:[ingest|read|write]} -> {id,name,scopes,key} key shown once
- DELETE /api-keys/{id}?confirm=true

## Audit & Bundles
AuditLog: {id,actor_email,action,entity_type,entity_id,detail,created_at}
- GET /audit?entity_type=&limit=
Bundle: {id,deployment_id,sha256,signature,public_key,created_at,manifest}
- POST /deployments/{id}/bundle -> Bundle (JSON evidence stored in DB, Ed25519 signed)
- GET /bundles/{id} ; GET /bundles/{id}/download -> JSON file
- POST /bundles/{id}/verify -> {valid,sha256_matches,signature_valid}

## Health
- GET /healthz -> {status:"ok",version}
- GET /readyz -> {status:"ok"|"degraded",db:"ok"|"error",redis:"ok"|"error"|"memory"}

Seed: org "Sandbox Tenant" slug sandbox, demo@fieldpulse.dev/fieldpulse-demo owner, sandbox=true on org.
Env vars: DATABASE_URL, REDIS_URL, JWT_SECRET, JWT_ACCESS_MINUTES, JWT_REFRESH_DAYS, CORS_ORIGINS, APP_URL, ENVIRONMENT, COOKIE_SECURE, TRUST_PROXY, HIBP_CHECK, CONNECTOR_ENCRYPTION_KEY (base64 32B AES-GCM), RAZORPAY_KEY_ID/KEY_SECRET/WEBHOOK_SECRET, SELLER_STATE_CODE, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_STARTER/GROWTH/ENTERPRISE, BUNDLE_SIGNING_PRIVATE_KEY (base64 raw Ed25519 seed), INGEST_SIGNING_SECRET, PORT; web build-time API_INTERNAL_URL (+ NEXT_PUBLIC_API_URL legacy fallback); worker API_URL/API_KEY/SWEEP_INTERVAL_SECONDS/API_PATH. See .env.example.
