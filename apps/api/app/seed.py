"""Idempotent sandbox seed: Sandbox Tenant, demo owner, 3 envs, ~7d telemetry,
runbooks, deployments (promoted/rolled_back/draft/verifying), incidents, invoices, audit.
Sample data is disclosed via org.sandbox=true. Re-running refreshes heartbeats only."""
from __future__ import annotations
import asyncio, logging, os, random
from datetime import timedelta
from sqlalchemy import func, select
from app.db import SessionLocal
from app.helpers import audit, new_incident
from app.models import (Deployment, DeploymentTransition, Environment, Incident, Invoice,
                        Membership, Org, Runbook, Subscription, TelemetryEvent, User, utcnow)
from app.routers.deployments import compute_diff
from app.crypto import encrypt_secret
from app.security import hash_password

log = logging.getLogger("fieldpulse.seed")
DEMO_EMAIL = "demo@fieldpulse.dev"
# Known demo credential by design (sandbox org only); override in real deploys.
DEMO_PASSWORD = os.environ.get("DEMO_PASSWORD") or "fieldpulse-demo"

async def _ensure_user(session, email: str) -> User:
    user = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if user is None:
        user = User(email=email, password_hash=hash_password(DEMO_PASSWORD))
        session.add(user); await session.flush()
    return user

async def seed() -> None:
    async with SessionLocal() as session:
        org = (await session.execute(select(Org).where(Org.slug == "sandbox"))).scalars().first()
        if org is not None:
            envs = (await session.execute(select(Environment).where(
                Environment.org_id == org.id))).scalars().all()
            for env in envs:  # keep demo heartbeats fresh across redeploys
                env.last_heartbeat_at = utcnow() - timedelta(minutes=2)
                if env.status == "down":
                    env.status = "degraded" if "worker" in env.name else "healthy"
            await session.commit()
            log.info("seed: sandbox org exists, heartbeats refreshed")
            return
        org = Org(name="Sandbox Tenant", slug="sandbox", plan="growth", sandbox=True)
        session.add(org); await session.flush()
        owner = await _ensure_user(session, DEMO_EMAIL)
        fde = await _ensure_user(session, "fde@fieldpulse.dev")
        viewer = await _ensure_user(session, "viewer@fieldpulse.dev")
        session.add_all([Membership(org_id=org.id, user_id=owner.id, role="owner"),
                         Membership(org_id=org.id, user_id=fde.id, role="fde"),
                         Membership(org_id=org.id, user_id=viewer.id, role="viewer"),
                         Subscription(org_id=org.id, plan="growth", status="active",
                                      current_period_end=utcnow() + timedelta(days=21))])
        now = utcnow()
        env_specs = [
            ("acme-prod-api", "Acme Manufacturing", "production", "https", "https://api.acme.example/health", "v2.4.0", "v2.5.0", "healthy", 99.9, 120, 0.0),
            ("acme-prod-worker", "Acme Manufacturing", "production", "https", "https://worker.acme.example/health", "v2.4.0", "v2.4.0", "degraded", 99.5, 340, 0.02),
            ("globex-staging", "Globex Logistics", "staging", "webhook", "https://staging.globex.example/health", "v2.5.0-rc1", "v2.5.0-rc1", "healthy", 99.0, 210, 0.002),
        ]
        envs = []
        for name, client, kind, ctype, endpoint, current, desired, status, sla, _lat, _err in env_specs:
            env = Environment(org_id=org.id, name=name, client_name=client, kind=kind,
                              connector_type=ctype, connector_endpoint=endpoint,
                              connector_secret=encrypt_secret("sandbox-connector-secret"), current_version=current,
                              desired_version=desired, status=status, sla_target_pct=sla,
                              last_heartbeat_at=now - timedelta(minutes=2))
            session.add(env); envs.append(env)
        await session.flush()
        rng = random.Random(42)
        count = 0
        for env, spec in zip(envs, env_specs):
            base_lat, err_rate = spec[9], spec[10]
            for step in range(7 * 24):  # hourly for 7 days
                ts = now - timedelta(hours=(7 * 24 - step))
                is_error = rng.random() < err_rate
                session.add(TelemetryEvent(
                    org_id=org.id, environment_id=env.id,
                    event_id=f"seed-{env.name}-{step}", kind="error" if is_error else "heartbeat",
                    latency_ms=round(base_lat * rng.uniform(0.6, 1.8), 1), error=is_error,
                    message="upstream timeout" if is_error else "ok", received_at=ts))
                count += 1
            for step in range(12):  # recent hourly, worker degrading
                ts = now - timedelta(hours=12 - step)
                recent_err = 0.25 if env.name.endswith("worker") and step >= 8 else err_rate
                is_error = rng.random() < recent_err
                session.add(TelemetryEvent(
                    org_id=org.id, environment_id=env.id,
                    event_id=f"seed-{env.name}-recent-{step}", kind="metric",
                    latency_ms=round(base_lat * rng.uniform(0.7, 2.2), 1), error=is_error,
                    message="queue latency spike" if is_error else "ok", received_at=ts))
                count += 1
        runbook = Runbook(org_id=org.id, name="Standard client rollout",
                          description="Preflight checks, deploy, verify health, notify client.",
                          steps=[{"order": 1, "title": "Preflight health check", "kind": "check", "command": "GET /healthz"},
                                 {"order": 2, "title": "Deploy release bundle", "kind": "deploy", "command": "fieldpulse deploy --env {env}"},
                                 {"order": 3, "title": "Verify telemetry + SLA", "kind": "verify", "command": "fieldpulse verify --window 15m"},
                                 {"order": 4, "title": "Notify client channel", "kind": "notify", "command": None}])
        hotfix = Runbook(org_id=org.id, name="Hotfix rollout", description="Expedited patch path with rollback checkpoint.",
                         steps=[{"order": 1, "title": "Snapshot current version", "kind": "check", "command": None},
                                {"order": 2, "title": "Deploy hotfix", "kind": "deploy", "command": None},
                                {"order": 3, "title": "Verify error rate", "kind": "verify", "command": None}])
        session.add_all([runbook, hotfix]); await session.flush()
        dep_specs = [
            (envs[0], runbook, "v2.3.0", "v2.4.0", "PROMOTED", DEMO_EMAIL, "release train"),
            (envs[1], hotfix, "v2.4.0", "v2.4.1", "ROLLED_BACK", "fde@fieldpulse.dev", "error rate regression"),
            (envs[0], runbook, "v2.4.0", "v2.5.0", "DRAFT", DEMO_EMAIL, None),
            (envs[2], runbook, "v2.4.0", "v2.5.0-rc1", "VERIFYING", "fde@fieldpulse.dev", "staging validation"),
        ]
        for env, rb, frm, to, state, actor, reason in dep_specs:
            dep = Deployment(org_id=org.id, environment_id=env.id, runbook_id=rb.id,
                             from_version=frm, to_version=to, state=state, created_by=actor,
                             approved_by=actor if state != "DRAFT" else None,
                             approval_reason=reason, dry_run_diff=compute_diff(env, to, rb),
                             created_at=now - timedelta(days=2), updated_at=now - timedelta(days=1))
            session.add(dep); await session.flush()
            path = {"PROMOTED": ["DRAFT", "VERIFYING", "PROMOTED"],
                    "ROLLED_BACK": ["DRAFT", "VERIFYING", "PROMOTED", "ROLLED_BACK"],
                    "DRAFT": ["DRAFT"], "VERIFYING": ["DRAFT", "VERIFYING"]}[state]
            for a, b in zip(path, path[1:] or [path[0]]):
                session.add(DeploymentTransition(deployment_id=dep.id, from_state=a, to_state=b,
                                                 actor=actor, reason=reason or "created",
                                                 at=now - timedelta(days=1)))
        incidents = [
            new_incident(org.id, envs[1].id, "sev2", "drift", "Error budget burn on acme-prod-worker",
                         "Burn rate above 2x over 7d; queue latency spiking."),
            new_incident(org.id, envs[2].id, "sev3", "webhook", "Staging deploy webhook delayed",
                         "Globex staging webhook retried 3 times before delivery."),
            new_incident(org.id, envs[0].id, "sev4", "manual", "Certificate rotation reminder",
                         "Acme prod API TLS cert rotates next month."),
        ]
        incidents[1].status = "acknowledged"; incidents[1].acknowledged_at = now - timedelta(hours=3)
        incidents[1].assignee_id = fde.id
        incidents[2].status = "resolved"; incidents[2].resolved_at = now - timedelta(days=1)
        session.add_all(incidents)
        for i, months_ago in enumerate((2, 1)):
            start = now - timedelta(days=30 * months_ago)
            session.add(Invoice(org_id=org.id, number=f"FP-SANDBOX-{1001 + i}",
                                amount_paise=2359882, subtotal_paise=1999900, gst_paise=359982,
                                igst_paise=359982, currency="INR", provider="razorpay",
                                status="paid", period_start=start, period_end=start + timedelta(days=30),
                                sandbox=True))
        for action, entity, detail in [
                ("org.created", "org", "Sandbox Tenant seeded (sample data)"),
                ("deployment.promote", "deployment", "acme-prod-api v2.3.0 -> v2.4.0"),
                ("deployment.rollback", "deployment", "acme-prod-worker v2.4.1 rolled back"),
                ("incident.created", "incident", "Error budget burn on acme-prod-worker")]:
            audit(session, org.id, DEMO_EMAIL, action, entity, "", detail)
        await session.commit()
        log.info("seed: sandbox org created with %d telemetry events", count)

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(seed())
