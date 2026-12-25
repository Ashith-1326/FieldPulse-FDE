"""Runbooks, deployments (approval checkpoints), incidents, bundles."""
from __future__ import annotations
import hashlib, json
from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy import update as sa_update
from app.sanitize import sanitize_untrusted
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.db import get_session
from app.deps import Principal, get_principal, require_approve, require_write
from app.helpers import (StrictModel, ApiError, audit, deployment_out, idempotent_replay,
                         idempotent_store, incident_out, iso, new_incident,
                         runbook_out, sweep_org)
from app.models import (Bundle, Deployment, DeploymentTransition, Environment, Incident,
                        Runbook, User, utcnow)
from app.security import sign_bytes, verify_signature

router = APIRouter(tags=["deployments"])

class StepIn(StrictModel):
    order: int = Field(ge=0, le=10000)
    title: str = Field(min_length=1, max_length=300)
    kind: str = Field(default="check", max_length=32)
    command: str | None = Field(default=None, max_length=2000)
class RunbookIn(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=4000)
    steps: list[StepIn] = Field(default=[], max_length=100)
class DeploymentIn(StrictModel):
    environment_id: str = Field(max_length=64)
    runbook_id: str | None = Field(default=None, max_length=64)
    to_version: str = Field(min_length=1, max_length=100)
class CheckpointIn(StrictModel):
    confirm: bool = False; reason: str | None = Field(default=None, max_length=2000)
class IncidentIn(StrictModel):
    environment_id: str | None = Field(default=None, max_length=64)
    severity: str = Field(default="sev3", max_length=16)
    title: str = Field(min_length=1, max_length=500)
    detail: str = Field(default="", max_length=4000)
class IncidentPatch(StrictModel):
    status: str | None = Field(default=None, max_length=32)
    assignee_id: str | None = Field(default=None, max_length=64)

@router.get("/runbooks")
async def list_runbooks(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    rows = (await session.execute(select(Runbook).where(Runbook.org_id == p.org.id)
        .order_by(Runbook.created_at).limit(500))).scalars().all()
    return [runbook_out(r) for r in rows]

@router.post("/runbooks", status_code=201)
async def create_runbook(body: RunbookIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    for step in body.steps:
        if step.kind not in ("check", "deploy", "verify", "notify"):
            raise ApiError(422, "step kind must be check|deploy|verify|notify", "validation_error")
    steps = [{"order": s.order, "title": sanitize_untrusted(s.title, 300), "kind": s.kind,
              "command": sanitize_untrusted(s.command, 2000) if s.command else None}
             for s in sorted(body.steps, key=lambda s: s.order)]
    rb = Runbook(org_id=p.org.id, name=sanitize_untrusted(body.name, 200),
                 description=sanitize_untrusted(body.description, 4000), steps=steps)
    session.add(rb); await session.flush()
    audit(session, p.org.id, p.actor, "runbook.created", "runbook", rb.id, rb.name)
    await session.commit()
    return runbook_out(rb)

@router.get("/runbooks/{runbook_id}")
async def get_runbook(runbook_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    rb = (await session.execute(select(Runbook).where(
        Runbook.id == runbook_id, Runbook.org_id == p.org.id))).scalars().first()
    if rb is None:
        raise ApiError(404, "Runbook not found", "not_found")
    return runbook_out(rb)

def compute_diff(env: Environment, to_version: str, rb: Runbook | None) -> list[dict]:
    rows = [
        ("current_version", env.current_version, to_version),
        ("desired_version", env.desired_version, to_version),
        ("connector_endpoint", env.connector_endpoint, env.connector_endpoint),
        ("sla_target_pct", str(env.sla_target_pct), str(env.sla_target_pct)),
        ("runbook_steps", "0", str(len(rb.steps or [])) if rb else "0"),
    ]
    return [{"field": f, "current": c, "desired": d,
             "change": "update" if c != d else "no_change"} for f, c, d in rows]

async def _deployment_or_404(session, org_id, dep_id) -> Deployment:
    dep = (await session.execute(select(Deployment).where(
        Deployment.id == dep_id, Deployment.org_id == org_id))).scalars().first()
    if dep is None:
        raise ApiError(404, "Deployment not found", "not_found")
    return dep

@router.get("/deployments")
async def list_deployments(environment_id: str | None = None, state: str | None = None,
                           limit: int = Query(default=100, ge=1, le=500),
                           session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    q = select(Deployment).where(Deployment.org_id == p.org.id)
    if environment_id:
        q = q.where(Deployment.environment_id == environment_id)
    if state:
        q = q.where(Deployment.state == state)
    rows = (await session.execute(q.order_by(Deployment.created_at.desc()).limit(limit))).scalars().all()
    return [await deployment_out(session, d) for d in rows]

@router.post("/deployments", status_code=201)
async def create_deployment(body: DeploymentIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    env = (await session.execute(select(Environment).where(
        Environment.id == body.environment_id, Environment.org_id == p.org.id))).scalars().first()
    if env is None:
        raise ApiError(404, "Environment not found", "not_found")
    rb = None
    if body.runbook_id:
        rb = (await session.execute(select(Runbook).where(
            Runbook.id == body.runbook_id, Runbook.org_id == p.org.id))).scalars().first()
        if rb is None:
            raise ApiError(404, "Runbook not found", "not_found")
    dep = Deployment(org_id=p.org.id, environment_id=env.id, runbook_id=rb.id if rb else None,
                     from_version=env.current_version, to_version=sanitize_untrusted(body.to_version, 100), state="DRAFT",
                     created_by=p.actor, dry_run_diff=compute_diff(env, sanitize_untrusted(body.to_version, 100), rb))
    session.add(dep); await session.flush()
    session.add(DeploymentTransition(deployment_id=dep.id, from_state="DRAFT", to_state="DRAFT",
                                     actor=p.actor, reason="created with dry-run diff"))
    env.desired_version = dep.to_version
    audit(session, p.org.id, p.actor, "deployment.created", "deployment", dep.id,
          f"{env.name}: {dep.from_version} -> {dep.to_version}")
    await session.commit()
    return await deployment_out(session, dep)

@router.get("/deployments/{dep_id}")
async def get_deployment(dep_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    return await deployment_out(session, await _deployment_or_404(session, p.org.id, dep_id))

@router.post("/deployments/{dep_id}/dry-run")
async def dry_run(dep_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    dep = await _deployment_or_404(session, p.org.id, dep_id)
    if dep.state != "DRAFT":
        raise ApiError(409, f"Dry-run only in DRAFT (current {dep.state})", "invalid_transition")
    env = await session.get(Environment, dep.environment_id)
    rb = await session.get(Runbook, dep.runbook_id) if dep.runbook_id else None
    dep.dry_run_diff = compute_diff(env, dep.to_version, rb)
    audit(session, p.org.id, p.actor, "deployment.dry_run", "deployment", dep.id, "")
    await session.commit()
    return await deployment_out(session, dep)

TRANSITIONS = {"verify": ({"DRAFT"}, "VERIFYING"), "promote": ({"VERIFYING"}, "PROMOTED"),
               "rollback": ({"PROMOTED", "VERIFYING"}, "ROLLED_BACK"),
               "audit": ({"PROMOTED", "ROLLED_BACK"}, "AUDITED")}

async def _checkpoint(dep_id: str, action: str, body: CheckpointIn, session, p,
                      idempotency_key: str | None = None) -> dict:
    require_approve(p)
    if idempotency_key and len(idempotency_key) > 200:
        raise ApiError(422, "Idempotency-Key too long", "validation_error")
    if not body.confirm:
        raise ApiError(400, "Approval checkpoint: confirm=true required", "confirmation_required")
    if p.role != "owner" and not (body.reason or "").strip():
        raise ApiError(400, "Approval checkpoint: reason required for non-owner approvers", "reason_required")
    route = f"deployment:{dep_id}:{action}"
    replay = await idempotent_replay(session, p.org.id, route, idempotency_key)
    if replay is not None:
        return replay
    dep = await _deployment_or_404(session, p.org.id, dep_id)
    allowed, target = TRANSITIONS[action]
    if dep.state not in allowed:
        raise ApiError(409, f"Cannot {action} from {dep.state}", "invalid_transition")
    env = await session.get(Environment, dep.environment_id)
    if env is None or env.org_id != p.org.id:
        raise ApiError(404, "Environment not found", "not_found")
    if action == "promote" and env.current_version not in (dep.from_version, dep.to_version):
        raise ApiError(409, "Environment version drifted since deployment creation; "
                            "create a fresh deployment", "version_drift")
    previous = dep.state
    # Atomic state claim: concurrent checkpoints cannot both transition.
    claimed = await session.execute(sa_update(Deployment).where(
        Deployment.id == dep.id, Deployment.org_id == p.org.id,
        Deployment.state == previous).values(state=target))
    if claimed.rowcount != 1:
        await session.rollback()
        raise ApiError(409, f"Cannot {action} from {previous} (concurrent transition)",
                       "invalid_transition")
    dep.state = target
    dep.approved_by = p.actor
    dep.approval_reason = sanitize_untrusted(body.reason, 2000) if body.reason else None
    dep.updated_at = utcnow()
    if action == "promote":
        env.current_version = dep.to_version
        env.desired_version = dep.to_version
    elif action == "rollback" and previous == "PROMOTED":
        env.current_version = dep.from_version
        env.desired_version = dep.from_version
    elif action == "rollback":
        # Never promoted: current_version was never moved by this deployment;
        # only unwind the desired pointer if it still points at to_version.
        if env.desired_version == dep.to_version:
            env.desired_version = env.current_version
    session.add(DeploymentTransition(deployment_id=dep.id, from_state=previous, to_state=target,
                                     actor=p.actor, reason=sanitize_untrusted(body.reason, 2000) if body.reason else ""))
    audit(session, p.org.id, p.actor, f"deployment.{action}", "deployment", dep.id,
          f"{previous} -> {target}: {body.reason or ''}")
    out = await deployment_out(session, dep)
    await idempotent_store(session, p.org.id, route, idempotency_key, out)
    await session.commit()
    return out

@router.post("/deployments/{dep_id}/verify")
async def verify(dep_id: str, body: CheckpointIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal), idempotency_key: str | None = Header(default=None)):
    return await _checkpoint(dep_id, "verify", body, session, p, idempotency_key)
@router.post("/deployments/{dep_id}/promote")
async def promote(dep_id: str, body: CheckpointIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal), idempotency_key: str | None = Header(default=None)):
    return await _checkpoint(dep_id, "promote", body, session, p, idempotency_key)
@router.post("/deployments/{dep_id}/rollback")
async def rollback(dep_id: str, body: CheckpointIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal), idempotency_key: str | None = Header(default=None)):
    return await _checkpoint(dep_id, "rollback", body, session, p, idempotency_key)
@router.post("/deployments/{dep_id}/audit")
async def audit_deployment(dep_id: str, body: CheckpointIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal), idempotency_key: str | None = Header(default=None)):
    return await _checkpoint(dep_id, "audit", body, session, p, idempotency_key)

# ---- Incidents ----
@router.get("/incidents")
async def list_incidents(status: str | None = None, severity: str | None = None,
                         environment_id: str | None = None,
                         limit: int = Query(default=100, ge=1, le=500),
                         session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    q = select(Incident).where(Incident.org_id == p.org.id)
    if status:
        q = q.where(Incident.status == status)
    if severity:
        q = q.where(Incident.severity == severity)
    if environment_id:
        q = q.where(Incident.environment_id == environment_id)
    rows = (await session.execute(q.order_by(Incident.created_at.desc()).limit(limit))).scalars().all()
    return [await incident_out(session, i) for i in rows]

@router.post("/incidents", status_code=201)
async def create_incident(body: IncidentIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    if body.severity not in ("sev1", "sev2", "sev3", "sev4"):
        raise ApiError(422, "severity must be sev1..sev4", "validation_error")
    if body.environment_id:
        env = (await session.execute(select(Environment).where(
            Environment.id == body.environment_id, Environment.org_id == p.org.id))).scalars().first()
        if env is None:
            raise ApiError(404, "Environment not found", "not_found")
    inc = new_incident(p.org.id, body.environment_id, body.severity, "manual", body.title, body.detail)
    session.add(inc); await session.flush()
    audit(session, p.org.id, p.actor, "incident.created", "incident", inc.id, inc.title)
    await session.commit()
    return await incident_out(session, inc)

@router.post("/incidents/sweep")
async def sweep(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    created = await sweep_org(session, p.org.id, actor=p.actor)
    await session.commit()
    return {"created": [await incident_out(session, i) for i in created]}

@router.patch("/incidents/{incident_id}")
async def patch_incident(incident_id: str, body: IncidentPatch,
                         session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    inc = (await session.execute(select(Incident).where(
        Incident.id == incident_id, Incident.org_id == p.org.id))).scalars().first()
    if inc is None:
        raise ApiError(404, "Incident not found", "not_found")
    if body.status is not None:
        if body.status not in ("open", "acknowledged", "resolved"):
            raise ApiError(422, "status must be open|acknowledged|resolved", "validation_error")
        inc.status = body.status
        if body.status == "acknowledged":
            inc.acknowledged_at = utcnow(); inc.resolved_at = None
        elif body.status == "resolved":
            inc.resolved_at = utcnow()
        elif body.status == "open":
            inc.acknowledged_at = None; inc.resolved_at = None
    if body.assignee_id is not None:
        from app.models import Membership
        member = (await session.execute(select(Membership).where(
            Membership.org_id == p.org.id, Membership.user_id == body.assignee_id))).scalars().first()
        if member is None:
            raise ApiError(404, "Assignee not found", "not_found")
        inc.assignee_id = body.assignee_id
    audit(session, p.org.id, p.actor, "incident.updated", "incident", inc.id,
          f"status={inc.status} assignee={inc.assignee_id}")
    await session.commit()
    return await incident_out(session, inc)

# ---- Bundles ----
def bundle_out(b: Bundle) -> dict:
    return {"id": b.id, "deployment_id": b.deployment_id, "sha256": b.sha256,
            "signature": b.signature, "public_key": b.public_key,
            "created_at": iso(b.created_at), "manifest": b.manifest}

def _canonical(manifest: dict) -> bytes:
    return json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()

@router.post("/deployments/{dep_id}/bundle", status_code=201)
async def create_bundle(dep_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    dep = await _deployment_or_404(session, p.org.id, dep_id)
    env = await session.get(Environment, dep.environment_id)
    rb = await session.get(Runbook, dep.runbook_id) if dep.runbook_id else None
    manifest = {"kind": "fieldpulse.deployment-evidence", "version": 1,
                "org": {"id": p.org.id, "name": p.org.name, "slug": p.org.slug, "sandbox": p.org.sandbox},
                "deployment": await deployment_out(session, dep),
                "environment": {"id": env.id, "name": env.name, "client_name": env.client_name,
                                "kind": env.kind, "current_version": env.current_version},
                "runbook": runbook_out(rb) if rb else None,
                "generated_by": p.actor, "generated_at": iso(utcnow())}
    data = _canonical(manifest)
    signature, public_key = sign_bytes(data)
    bundle = Bundle(org_id=p.org.id, deployment_id=dep.id, sha256=hashlib.sha256(data).hexdigest(),
                    signature=signature, public_key=public_key, manifest=manifest)
    session.add(bundle); await session.flush()
    audit(session, p.org.id, p.actor, "bundle.created", "bundle", bundle.id, f"deployment {dep.id}")
    await session.commit()
    return bundle_out(bundle)

async def _bundle_or_404(session, org_id, bundle_id) -> Bundle:
    b = (await session.execute(select(Bundle).where(
        Bundle.id == bundle_id, Bundle.org_id == org_id))).scalars().first()
    if b is None:
        raise ApiError(404, "Bundle not found", "not_found")
    return b

@router.get("/bundles/{bundle_id}")
async def get_bundle(bundle_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    return bundle_out(await _bundle_or_404(session, p.org.id, bundle_id))

@router.get("/bundles/{bundle_id}/download")
async def download_bundle(bundle_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    b = await _bundle_or_404(session, p.org.id, bundle_id)
    return JSONResponse(content=bundle_out(b), headers={
        "Content-Disposition": f'attachment; filename="fieldpulse-bundle-{b.id}.json"'})

@router.post("/bundles/{bundle_id}/verify")
async def verify_bundle(bundle_id: str, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    b = await _bundle_or_404(session, p.org.id, bundle_id)
    data = _canonical(b.manifest)
    sha_ok = hashlib.sha256(data).hexdigest() == b.sha256
    sig_ok = verify_signature(data, b.signature, b.public_key)
    return {"valid": sha_ok and sig_ok, "sha256_matches": sha_ok, "signature_valid": sig_ok}
