"""Overview, environments, telemetry ingest."""
from __future__ import annotations
import hashlib, hmac, json
from datetime import timedelta
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.config import settings
from app.crypto import encrypt_secret
from app.sanitize import sanitize_untrusted
from app.ssrf import validate_url
from app.db import get_session
from app.deps import Principal, get_principal, require_approve, require_scope, require_write
from app.helpers import (StrictModel, PLAN_MAP, ApiError, audit, deployment_out, env_out, env_sla,
                         incident_out, lock_org, new_incident, telemetry_out, telemetry_series,
                         usage_out)
from app.models import (Bundle, Deployment, DeploymentTransition, Environment, Incident,
                        TelemetryEvent, utcnow)

router = APIRouter(tags=["core"])

async def _env_or_404(session: AsyncSession, org_id: str, env_id: str) -> Environment:
    env = (await session.execute(select(Environment).where(
        Environment.id == env_id, Environment.org_id == org_id))).scalars().first()
    if env is None:
        raise ApiError(404, "Environment not found", "not_found")
    return env

@router.get("/overview")
async def overview(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    envs = (await session.execute(select(Environment).where(Environment.org_id == p.org.id))).scalars().all()
    env_rows = [await env_out(session, e) for e in envs]
    dep_counts = dict((await session.execute(select(Deployment.state, func.count())
        .where(Deployment.org_id == p.org.id).group_by(Deployment.state))).all())
    from sqlalchemy import case
    inc_row = (await session.execute(select(
        func.count(), func.sum(case((Incident.severity == "sev1", 1), else_=0)),
        func.sum(case((Incident.severity == "sev2", 1), else_=0))).where(
        Incident.org_id == p.org.id,
        Incident.status.in_(("open", "acknowledged"))))).one()
    open_inc = {"total": inc_row[0], "sev1": int(inc_row[1] or 0), "sev2": int(inc_row[2] or 0)}
    recent_deps = (await session.execute(select(Deployment).where(Deployment.org_id == p.org.id)
        .order_by(Deployment.created_at.desc()).limit(5))).scalars().all()
    recent_incs = (await session.execute(select(Incident).where(Incident.org_id == p.org.id)
        .order_by(Incident.created_at.desc()).limit(5))).scalars().all()
    uptimes = [r["uptime_pct"] for r in env_rows]
    return {
        "environments": {"total": len(envs),
                         "healthy": sum(1 for e in envs if e.status == "healthy"),
                         "degraded": sum(1 for e in envs if e.status == "degraded"),
                         "down": sum(1 for e in envs if e.status == "down")},
        "deployments": {"total": sum(dep_counts.values()), "promoted": dep_counts.get("PROMOTED", 0) + dep_counts.get("AUDITED", 0),
                        "rolled_back": dep_counts.get("ROLLED_BACK", 0),
                        "in_flight": dep_counts.get("DRAFT", 0) + dep_counts.get("VERIFYING", 0)},
        "incidents": {"open": open_inc["total"], "sev1": open_inc["sev1"],
                      "sev2": open_inc["sev2"]},
        "sla": {"avg_uptime_pct": round(sum(uptimes) / len(uptimes), 3) if uptimes else 100.0,
                "worst_burn_rate": max((r["burn_rate"] for r in env_rows), default=0.0)},
        "usage": await usage_out(session, p.org),
        "recent_deployments": [await deployment_out(session, d) for d in recent_deps],
        "recent_incidents": [await incident_out(session, i) for i in recent_incs],
        "telemetry_series": await telemetry_series(session, p.org.id),
        "sandbox": p.org.sandbox,
    }

class EnvIn(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    client_name: str = Field(default="", max_length=200)
    kind: str = Field(default="staging", max_length=32)
    connector_type: str = Field(default="https", max_length=100)
    connector_endpoint: str = Field(default="", max_length=500)
    connector_secret: str | None = Field(default=None, max_length=500)
    sla_target_pct: float = Field(default=99.9, gt=0, le=100)
    current_version: str = Field(default="", max_length=100)
class EnvPatch(StrictModel):
    name: str | None = Field(default=None, max_length=200)
    desired_version: str | None = Field(default=None, max_length=100)
    sla_target_pct: float | None = Field(default=None, gt=0, le=100)
    connector_endpoint: str | None = Field(default=None, max_length=500)

@router.get("/environments")
async def list_envs(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    envs = (await session.execute(select(Environment).where(Environment.org_id == p.org.id)
        .order_by(Environment.created_at).limit(500))).scalars().all()
    return [await env_out(session, e) for e in envs]

@router.post("/environments", status_code=201)
async def create_env(body: EnvIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    validate_url(body.connector_endpoint, resolve=False)  # DNS re-checked before any outbound fetch (ssrf.validate_url default)
    if body.kind not in ("staging", "production"):
        raise ApiError(422, "kind must be staging|production", "validation_error")
    await lock_org(session, p.org.id)
    usage = await usage_out(session, p.org)
    if usage["environments"] >= usage["environment_quota"]:
        raise ApiError(402, f"Plan limit: {usage['environment_quota']} environments on {p.org.plan}", "plan_limit")
    env = Environment(org_id=p.org.id, name=sanitize_untrusted(body.name, 200),
                      client_name=sanitize_untrusted(body.client_name, 200), kind=body.kind,
                      connector_type=body.connector_type, connector_endpoint=body.connector_endpoint,
                      connector_secret=encrypt_secret(body.connector_secret or ""),
                      current_version=sanitize_untrusted(body.current_version, 100),
                      desired_version=sanitize_untrusted(body.current_version, 100), sla_target_pct=body.sla_target_pct, status="unknown")
    session.add(env); await session.flush()
    audit(session, p.org.id, p.actor, "environment.created", "environment", env.id, env.name)
    await session.commit()
    return await env_out(session, env)

@router.get("/environments/{env_id}")
async def get_env(env_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    env = await _env_or_404(session, p.org.id, env_id)
    out = await env_out(session, env)
    out["telemetry_series"] = await telemetry_series(session, p.org.id, env.id)
    events = (await session.execute(select(TelemetryEvent).where(
        TelemetryEvent.org_id == p.org.id, TelemetryEvent.environment_id == env.id)
        .order_by(TelemetryEvent.received_at.desc()).limit(20))).scalars().all()
    out["recent_events"] = [telemetry_out(t) for t in events]
    return out

@router.patch("/environments/{env_id}")
async def patch_env(env_id: str, body: EnvPatch, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    env = await _env_or_404(session, p.org.id, env_id)
    if body.connector_endpoint:
        validate_url(body.connector_endpoint, resolve=False)  # DNS re-checked before any outbound fetch (ssrf.validate_url default)
    for field_name, value in body.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(env, field_name,
                    sanitize_untrusted(value, 200) if field_name in ("name", "desired_version") else value)
    audit(session, p.org.id, p.actor, "environment.updated", "environment", env.id, env.name)
    await session.commit()
    return await env_out(session, env)

@router.delete("/environments/{env_id}")
async def delete_env(env_id: str, confirm: bool = Query(default=False),
                     session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if p.org.sandbox:
        # Seeded demo environments are shared by every recruiter; deleting
        # one is not restored by the heartbeat-only seed refresh.
        raise ApiError(403, "Seeded Sandbox Tenant environments cannot be "
                            "deleted; register your own organization to use this",
                       "sandbox_restricted")
    if not confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    env = await _env_or_404(session, p.org.id, env_id)
    audit(session, p.org.id, p.actor, "environment.deleted", "environment", env.id, env.name)
    # Cascade explicitly: FK children would otherwise 500 on Postgres.
    from sqlalchemy import delete as sa_delete
    dep_ids = (await session.execute(select(Deployment.id).where(
        Deployment.environment_id == env.id, Deployment.org_id == p.org.id))).scalars().all()
    if dep_ids:
        await session.execute(sa_delete(Bundle).where(Bundle.deployment_id.in_(dep_ids)))
        await session.execute(sa_delete(DeploymentTransition).where(
            DeploymentTransition.deployment_id.in_(dep_ids)))
        await session.execute(sa_delete(Deployment).where(Deployment.id.in_(dep_ids)))
    await session.execute(sa_delete(Incident).where(
        Incident.environment_id == env.id, Incident.org_id == p.org.id))
    await session.execute(sa_delete(TelemetryEvent).where(
        TelemetryEvent.environment_id == env.id, TelemetryEvent.org_id == p.org.id))
    await session.delete(env); await session.commit()
    return {"deleted": True, "id": env_id}

def _verify_ingest_signature(raw: bytes, signature: str | None, timestamp: str | None = None) -> None:
    """HMAC over "<timestamp>.<body>" with 5-minute replay window when a signing
    secret is configured. Legacy body-only signatures are rejected once a
    timestamp header is present; without secret, API-key auth still applies."""
    if not settings.ingest_signing_secret:
        return
    if not timestamp:
        raise ApiError(401, "X-Timestamp header required", "invalid_signature")
    try:
        ts = int(timestamp)
    except ValueError:
        raise ApiError(401, "Invalid X-Timestamp", "invalid_signature")
    import time as _time
    if abs(int(_time.time()) - ts) > 300:
        raise ApiError(401, "Stale X-Timestamp (replay window exceeded)", "invalid_signature")
    expected = hmac.new(settings.ingest_signing_secret.encode(),
                        f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
    if not signature or not hmac.compare_digest(expected, signature.strip().lower()):
        raise ApiError(401, "Invalid X-Signature", "invalid_signature")

def _json_object(raw: bytes) -> dict:
    if len(raw) > 64 * 1024:
        raise ApiError(413, "Ingest body too large", "payload_too_large")
    try:
        body = json.loads(raw or b"{}")
    except json.JSONDecodeError:
        raise ApiError(422, "Invalid JSON body", "validation_error")
    if not isinstance(body, dict):
        raise ApiError(422, "JSON object body required", "validation_error")
    return body

def _str_field(body: dict, name: str, max_len: int, default: str = "") -> str:
    value = body.get(name, default)
    if value is None:
        return default
    if not isinstance(value, str) or len(value) > max_len:
        raise ApiError(422, f"{name} must be a string <= {max_len} chars", "validation_error")
    return value

@router.post("/ingest/telemetry")
async def ingest_telemetry(request: Request, session: AsyncSession = Depends(get_session),
                           p: Principal = Depends(get_principal)):
    require_scope(p, "ingest")
    raw = await request.body()
    _verify_ingest_signature(raw, request.headers.get("x-signature"), request.headers.get("x-timestamp"))
    body = _json_object(raw)
    event_id = _str_field(body, "event_id", 200)
    env_id = _str_field(body, "environment_id", 64)
    kind = _str_field(body, "kind", 32, "heartbeat")
    latency = body.get("latency_ms")
    if latency is not None and (isinstance(latency, bool)
            or not isinstance(latency, (int, float)) or not (0 <= latency <= 3_600_000)):
        raise ApiError(422, "latency_ms must be a number in [0, 3600000]", "validation_error")
    if "error" in body and not isinstance(body["error"], bool):
        raise ApiError(422, "error must be a boolean", "validation_error")
    _str_field(body, "message", 10000); _str_field(body, "version", 100)
    if not event_id or not env_id:
        raise ApiError(422, "event_id and environment_id required", "validation_error")
    if kind not in ("heartbeat", "metric", "error", "deploy"):
        raise ApiError(422, "kind must be heartbeat|metric|error|deploy", "validation_error")
    env = await _env_or_404(session, p.org.id, env_id)
    existing = (await session.execute(select(TelemetryEvent).where(
        TelemetryEvent.org_id == p.org.id, TelemetryEvent.event_id == event_id))).scalars().first()
    if existing:
        return {"accepted": True, "duplicate": True, "environment_status": env.status, "incident_created": False}
    usage = await usage_out(session, p.org)
    if usage["telemetry_events"] >= usage["telemetry_quota"]:
        raise ApiError(402, f"Plan limit: {usage['telemetry_quota']} telemetry events/month on {p.org.plan}", "plan_limit")
    is_error = bool(body.get("error", kind == "error"))
    event = TelemetryEvent(org_id=p.org.id, environment_id=env.id, event_id=event_id, kind=kind,
                           latency_ms=latency, error=is_error,
                           message=sanitize_untrusted(body.get("message", ""), 2000))
    session.add(event)
    env.last_heartbeat_at = utcnow()
    if body.get("version") and kind == "deploy":
        env.current_version = _str_field(body, "version", 100)
    await session.flush()
    # status from last-hour error rate
    since = utcnow() - timedelta(hours=1)
    total = (await session.execute(select(func.count()).where(
        TelemetryEvent.environment_id == env.id, TelemetryEvent.received_at >= since))).scalar_one()
    errors = (await session.execute(select(func.count()).where(
        TelemetryEvent.environment_id == env.id, TelemetryEvent.received_at >= since,
        TelemetryEvent.error.is_(True)))).scalar_one()
    rate = errors / total if total else 0
    env.status = "down" if (total >= 4 and rate >= 0.5) else "degraded" if rate >= 0.1 else "healthy"
    incident_created = False
    if is_error and env.status in ("degraded", "down"):
        title = f"Telemetry errors on {env.name}"
        open_inc = (await session.execute(select(Incident).where(
            Incident.org_id == p.org.id, Incident.environment_id == env.id, Incident.title == title,
            Incident.status.in_(("open", "acknowledged"))))).scalars().first()
        if open_inc is None:
            session.add(new_incident(p.org.id, env.id, "sev2" if env.status == "down" else "sev3",
                                     "api", title, sanitize_untrusted(body.get("message", ""), 2000)))
            incident_created = True
    await session.commit()
    return {"accepted": True, "duplicate": False, "environment_status": env.status,
            "incident_created": incident_created}

@router.post("/ingest/webhook")
async def ingest_webhook(request: Request, session: AsyncSession = Depends(get_session),
                         p: Principal = Depends(get_principal)):
    require_scope(p, "ingest")
    raw = await request.body()
    _verify_ingest_signature(raw, request.headers.get("x-signature"), request.headers.get("x-timestamp"))
    body = _json_object(raw)
    event_id = _str_field(body, "event_id", 200)
    title = _str_field(body, "title", 500).strip()
    _str_field(body, "detail", 10000); _str_field(body, "source", 100)
    if not event_id or not title:
        raise ApiError(422, "event_id and title required", "validation_error")
    severity = _str_field(body, "severity", 16, "sev3")
    if severity not in ("sev1", "sev2", "sev3", "sev4"):
        raise ApiError(422, "severity must be sev1..sev4", "validation_error")
    env_id = _str_field(body, "environment_id", 64) or None
    if env_id:
        await _env_or_404(session, p.org.id, env_id)
    existing = (await session.execute(select(Incident).where(
        Incident.org_id == p.org.id, Incident.external_event_id == event_id))).scalars().first()
    if existing:
        return {"accepted": True, "duplicate": True, "incident": await incident_out(session, existing)}
    inc = new_incident(p.org.id, env_id, severity, "webhook", title,
                       sanitize_untrusted(body.get("detail", ""), 4000), external_event_id=event_id)
    if body.get("source"):
        inc.detail = sanitize_untrusted(f"source={body['source']} " + inc.detail, 4000)
    session.add(inc); await session.flush()
    audit(session, p.org.id, p.actor, "incident.created", "incident", inc.id, title)
    await session.commit()
    return {"accepted": True, "duplicate": False, "incident": await incident_out(session, inc)}

@router.get("/telemetry")
async def list_telemetry(environment_id: str | None = None, limit: int = Query(default=100, ge=1, le=500),
                         session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    q = select(TelemetryEvent).where(TelemetryEvent.org_id == p.org.id)
    if environment_id:
        q = q.where(TelemetryEvent.environment_id == environment_id)
    events = (await session.execute(q.order_by(TelemetryEvent.received_at.desc()).limit(limit))).scalars().all()
    return [telemetry_out(t) for t in events]
