"""Plans, errors, serializers, SLA math, audit, usage, drift sweep."""
from __future__ import annotations
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel, ConfigDict
from app.models import (AuditLog, Deployment, DeploymentTransition, Environment, IdempotencyRecord,
                        Incident, Membership, Org, Runbook, TelemetryEvent, User, utcnow)

class StrictModel(BaseModel):
    """All request bodies: unknown fields rejected, strings trimmed."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

async def idempotent_replay(session: AsyncSession, org_id: str, route: str, key: str | None):
    if not key:
        return None
    import hashlib
    rid = hashlib.sha256(f"{org_id}|{route}|{key}".encode()).hexdigest()
    rec = await session.get(IdempotencyRecord, rid)
    return rec.response if rec else None

async def idempotent_store(session: AsyncSession, org_id: str, route: str,
                           key: str | None, response: dict, status_code: int = 200) -> None:
    if not key:
        return
    import hashlib
    rid = hashlib.sha256(f"{org_id}|{route}|{key}".encode()).hexdigest()
    if await session.get(IdempotencyRecord, rid) is None:
        session.add(IdempotencyRecord(id=rid, org_id=org_id, route=route,
                                      status_code=status_code, response=response))

GST_RATE_PCT = 18
PLANS = [
    {"key": "starter", "name": "Starter", "price_inr_month": 4999, "price_paise": 499900, "currency": "INR", "gst_rate_pct": GST_RATE_PCT, "seats": 3, "environments": 3, "telemetry_events": 10000},
    {"key": "growth", "name": "Growth", "price_inr_month": 19999, "price_paise": 1999900, "currency": "INR", "gst_rate_pct": GST_RATE_PCT, "seats": 10, "environments": 15, "telemetry_events": 100000},
    {"key": "enterprise", "name": "Enterprise", "price_inr_month": 79999, "price_paise": 7999900, "currency": "INR", "gst_rate_pct": GST_RATE_PCT, "seats": 50, "environments": 100, "telemetry_events": 1000000},
]

def gst_breakdown(base_paise: int, buyer_state_code: str | None, seller_state_code: str) -> dict:
    """18% GST: CGST+SGST intra-state, IGST inter-state (paise integers)."""
    gst = round(base_paise * GST_RATE_PCT / 100)
    if buyer_state_code and seller_state_code and buyer_state_code == seller_state_code:
        cgst = gst // 2
        return {"subtotal_paise": base_paise, "gst_paise": gst, "cgst_paise": cgst,
                "sgst_paise": gst - cgst, "igst_paise": 0, "total_paise": base_paise + gst,
                "gst_type": "CGST+SGST"}
    return {"subtotal_paise": base_paise, "gst_paise": gst, "cgst_paise": 0,
            "sgst_paise": 0, "igst_paise": gst, "total_paise": base_paise + gst,
            "gst_type": "IGST"}
PLAN_MAP = {p["key"]: p for p in PLANS}
ROLES = ("owner", "fde", "client_admin", "viewer")
WRITE_ROLES = ("owner", "fde", "client_admin")
APPROVE_ROLES = ("owner", "fde")
SEV_SLA_HOURS = {"sev1": 1, "sev2": 4, "sev3": 24, "sev4": 72}

class ApiError(HTTPException):
    def __init__(self, status: int, detail: str, code: str | None = None):
        super().__init__(status_code=status, detail=detail)
        self.code = code

def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()

def audit(session: AsyncSession, org_id: str, actor: str, action: str,
          entity_type: str, entity_id: str = "", detail: str = "") -> None:
    from app.sanitize import sanitize_untrusted
    session.add(AuditLog(org_id=org_id, actor_email=str(actor)[:320], action=action,
                         entity_type=entity_type, entity_id=str(entity_id)[:64],
                         detail=sanitize_untrusted(detail, 1000)))

async def lock_org(session: AsyncSession, org_id: str) -> None:
    """Serialize quota/seat/owner-count checks per org (FOR UPDATE on PG;
    a no-op clause on SQLite where the single writer serializes anyway)."""
    await session.execute(select(Org.id).where(Org.id == org_id).with_for_update())

def user_out(u: User) -> dict:
    return {"id": u.id, "email": u.email, "created_at": iso(u.created_at)}
def org_out(o: Org) -> dict:
    # GSTIN/phone are billing PII: only the approve-gated /billing profile
    # exposes them, not every member's /auth/me.
    return {"id": o.id, "name": o.name, "slug": o.slug, "plan": o.plan,
            "sandbox": o.sandbox, "created_at": iso(o.created_at)}

async def env_sla(session: AsyncSession, env: Environment, days: int = 7) -> tuple[float, float]:
    """(uptime_pct, burn_rate) from telemetry error rate vs SLA target over window."""
    since = utcnow() - timedelta(days=days)
    # count errors separately: sum(boolean) is not dialect-portable
    total = (await session.execute(select(func.count()).where(
        TelemetryEvent.environment_id == env.id, TelemetryEvent.received_at >= since))).scalar_one()
    errors = (await session.execute(select(func.count()).where(
        TelemetryEvent.environment_id == env.id, TelemetryEvent.received_at >= since,
        TelemetryEvent.error.is_(True)))).scalar_one()
    if not total:
        return 100.0, 0.0
    error_rate = errors / total
    budget = max(1e-9, 1.0 - env.sla_target_pct / 100.0)
    return round(100.0 * (1 - error_rate), 3), round(error_rate / budget, 3)

async def env_out(session: AsyncSession, env: Environment) -> dict:
    uptime, burn = await env_sla(session, env)
    return {"id": env.id, "name": env.name, "client_name": env.client_name, "kind": env.kind,
            "connector_type": env.connector_type, "connector_endpoint": env.connector_endpoint,
            "connector_secret_masked": "••••••••" if env.connector_secret else "",
            "current_version": env.current_version, "desired_version": env.desired_version,
            "status": env.status, "last_heartbeat_at": iso(env.last_heartbeat_at),
            "sla_target_pct": env.sla_target_pct, "uptime_pct": uptime, "burn_rate": burn,
            "created_at": iso(env.created_at)}

def telemetry_out(t: TelemetryEvent) -> dict:
    return {"id": t.id, "environment_id": t.environment_id, "kind": t.kind,
            "latency_ms": t.latency_ms, "error": t.error, "message": t.message,
            "received_at": iso(t.received_at), "event_id": t.event_id}

def runbook_out(r: Runbook) -> dict:
    return {"id": r.id, "name": r.name, "description": r.description, "steps": r.steps or [],
            "created_at": iso(r.created_at)}

async def deployment_out(session: AsyncSession, d: Deployment) -> dict:
    env = await session.get(Environment, d.environment_id)
    rb = await session.get(Runbook, d.runbook_id) if d.runbook_id else None
    transitions = (await session.execute(select(DeploymentTransition)
        .where(DeploymentTransition.deployment_id == d.id)
        .order_by(DeploymentTransition.at))).scalars().all()
    return {"id": d.id, "environment_id": d.environment_id,
            "environment_name": env.name if env else "", "runbook_id": d.runbook_id,
            "runbook_name": rb.name if rb else "", "from_version": d.from_version,
            "to_version": d.to_version, "state": d.state, "created_by": d.created_by,
            "approved_by": d.approved_by, "approval_reason": d.approval_reason,
            "dry_run_diff": d.dry_run_diff or [],
            "transitions": [{"from_state": t.from_state, "to_state": t.to_state, "actor": t.actor,
                             "reason": t.reason, "at": iso(t.at)} for t in transitions],
            "created_at": iso(d.created_at), "updated_at": iso(d.updated_at)}

async def incident_out(session: AsyncSession, i: Incident) -> dict:
    env = await session.get(Environment, i.environment_id) if i.environment_id else None
    assignee = await session.get(User, i.assignee_id) if i.assignee_id else None
    return {"id": i.id, "environment_id": i.environment_id,
            "environment_name": env.name if env else "", "severity": i.severity,
            "source": i.source, "title": i.title, "detail": i.detail, "status": i.status,
            "assignee_id": i.assignee_id, "assignee_email": assignee.email if assignee else None,
            "sla_deadline_at": iso(i.sla_deadline_at), "created_at": iso(i.created_at),
            "acknowledged_at": iso(i.acknowledged_at), "resolved_at": iso(i.resolved_at)}

def audit_out(a: AuditLog) -> dict:
    return {"id": a.id, "actor_email": a.actor_email, "action": a.action,
            "entity_type": a.entity_type, "entity_id": a.entity_id, "detail": a.detail,
            "prev_hash": a.prev_hash, "entry_hash": a.entry_hash, "chain_seq": a.chain_seq,
            "created_at": iso(a.created_at)}

async def usage_out(session: AsyncSession, org: Org) -> dict:
    plan = PLAN_MAP.get(org.plan, PLANS[0])
    month_start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    seats = (await session.execute(select(func.count()).where(Membership.org_id == org.id))).scalar_one()
    envs = (await session.execute(select(func.count()).where(Environment.org_id == org.id))).scalar_one()
    telemetry = (await session.execute(select(func.count()).where(
        TelemetryEvent.org_id == org.id, TelemetryEvent.received_at >= month_start))).scalar_one()
    return {"seats": seats, "seat_quota": plan["seats"], "environments": envs,
            "environment_quota": plan["environments"], "telemetry_events": telemetry,
            "telemetry_quota": plan["telemetry_events"], "plan": org.plan,
            "overage": {"seats": max(0, seats - plan["seats"]),
                        "environments": max(0, envs - plan["environments"]),
                        "telemetry_events": max(0, telemetry - plan["telemetry_events"])}}

async def telemetry_series(session: AsyncSession, org_id: str,
                           environment_id: str | None = None, days: int = 7) -> list[dict]:
    """SQL-side daily aggregate (never loads raw events into memory)."""
    from sqlalchemy import case
    days = min(31, max(1, days))
    since = (utcnow() - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    day = func.date(TelemetryEvent.received_at)
    q = (select(day.label("d"), func.count().label("n"),
                func.sum(case((TelemetryEvent.error.is_(True), 1), else_=0)).label("errs"),
                func.avg(TelemetryEvent.latency_ms).label("avg_lat"))
         .where(TelemetryEvent.org_id == org_id, TelemetryEvent.received_at >= since))
    if environment_id:
        q = q.where(TelemetryEvent.environment_id == environment_id)
    rows = {str(r.d)[:10]: r for r in (await session.execute(q.group_by(day))).all()}
    out = []
    for i in range(days):
        key = (since + timedelta(days=i)).date().isoformat()
        r = rows.get(key)
        out.append({"ts": key, "events": int(r.n) if r else 0,
                    "errors": int(r.errs or 0) if r else 0,
                    "avg_latency_ms": round(float(r.avg_lat), 1) if r and r.avg_lat is not None else 0})
    return out

def new_incident(org_id: str, environment_id: str | None, severity: str, source: str,
                 title: str, detail: str = "", external_event_id: str | None = None) -> Incident:
    from app.sanitize import sanitize_untrusted
    return Incident(org_id=org_id, environment_id=environment_id, severity=severity, source=source,
                    title=sanitize_untrusted(title, 500), detail=sanitize_untrusted(detail, 4000),
                    status="open", external_event_id=external_event_id,
                    sla_deadline_at=utcnow() + timedelta(hours=SEV_SLA_HOURS.get(severity, 24)))

async def sweep_org(session: AsyncSession, org_id: str, actor: str = "system") -> list[Incident]:
    """Drift detection: stale heartbeat (>10m prod) / burn_rate>2. Deduped open per env+source."""
    created: list[Incident] = []
    envs = (await session.execute(select(Environment).where(Environment.org_id == org_id))).scalars().all()
    now = utcnow()
    for env in envs:
        _, burn = await env_sla(session, env)
        reasons = []
        stale_after = timedelta(minutes=10 if env.kind == "production" else 30)
        hb = env.last_heartbeat_at
        if hb is not None and hb.tzinfo is None:
            hb = hb.replace(tzinfo=timezone.utc)
        if hb is None or now - hb > stale_after:
            reasons.append(("sev2" if env.kind == "production" else "sev3",
                            f"Stale heartbeat on {env.name}",
                            f"No heartbeat since {iso(hb) or 'never'} (threshold {int(stale_after.total_seconds()//60)}m)."))
            env.status = "down" if env.kind == "production" else "degraded"
        if burn > 2:
            reasons.append(("sev2", f"Error budget burn on {env.name}",
                            f"Burn rate {burn} vs SLA target {env.sla_target_pct}% over 7d."))
            if env.status == "healthy":
                env.status = "degraded"
        for severity, title, detail in reasons:
            existing = (await session.execute(select(Incident).where(
                Incident.org_id == org_id, Incident.environment_id == env.id,
                Incident.source == "drift", Incident.title == title,
                Incident.status.in_(("open", "acknowledged"))))).scalars().first()
            if existing:
                continue
            inc = new_incident(org_id, env.id, severity, "drift", title, detail)
            session.add(inc); created.append(inc)
            audit(session, org_id, actor, "incident.created", "incident", "", title)
    await session.flush()
    return created
