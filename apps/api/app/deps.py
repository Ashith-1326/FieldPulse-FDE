"""Auth dependencies: HttpOnly cookie session (browser), Bearer access token
(non-browser clients), or X-API-Key fp_... (machine ingest, scoped/expiring/
revocable). Org isolation enforced here + per-query tenant predicates; on
Postgres the org is also bound to the transaction for RLS (app.org_id).
Cookie-authenticated mutations require the custom X-FieldPulse-Client header
(CSRF defense in depth alongside SameSite=Strict)."""
from __future__ import annotations
import hmac
from dataclasses import dataclass, field
from datetime import timezone
from fastapi import Depends, Header, Request
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
import jwt as pyjwt
from app.db import get_session
from app.helpers import APPROVE_ROLES, WRITE_ROLES, ApiError
from app.models import ApiKey, Membership, Org, User, UserSession, utcnow
from app.security import decode_token, parse_api_key_prefix, sha256_hex

ACCESS_COOKIE = "fp_access"
REFRESH_COOKIE = "fp_refresh"

@dataclass
class Principal:
    org: Org
    user: User | None = None
    role: str = "viewer"
    scopes: list[str] = field(default_factory=list)
    via_api_key: bool = False
    session_id: str = ""
    @property
    def actor(self) -> str:
        return self.user.email if self.user else "api-key"

async def _bind_rls(session: AsyncSession, org_id: str) -> None:
    if session.bind is not None and session.bind.dialect.name == "postgresql":
        await session.execute(text("SELECT set_config('app.org_id', :org, true)"), {"org": org_id})

async def get_principal(request: Request, session: AsyncSession = Depends(get_session),
                        authorization: str | None = Header(default=None),
                        x_api_key: str | None = Header(default=None)):
    if x_api_key:
        prefix = parse_api_key_prefix(x_api_key)
        if not prefix:
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        candidates = (await session.execute(select(ApiKey).where(
            ApiKey.prefix == prefix))).scalars().all()
        key = next((k for k in candidates
                    if hmac.compare_digest(k.key_hash, sha256_hex(x_api_key))), None)
        if key is None:
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        now = utcnow()
        exp = key.expires_at.replace(tzinfo=timezone.utc) if key.expires_at and key.expires_at.tzinfo is None else key.expires_at
        if key.revoked_at is not None or (exp is not None and exp <= now):
            raise ApiError(401, "API key revoked or expired", "invalid_api_key")
        org = await session.get(Org, key.org_id)
        if org is None:
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        scopes = list(key.scopes or [])
        # Central scope gate for EVERY route: ingest keys may only ingest,
        # read keys may only read, mutations need write. (Previously an
        # ingest key satisfied require_write and could mint write keys.)
        path = request.url.path
        if "/ingest/" in path:
            if not ({"ingest", "write"} & set(scopes)):
                raise ApiError(403, "API key lacks ingest scope", "forbidden")
        elif request.method in ("GET", "HEAD", "OPTIONS"):
            if not ({"read", "write"} & set(scopes)):
                raise ApiError(403, "API key lacks read scope", "forbidden")
        elif "write" not in scopes:
            raise ApiError(403, "API key lacks write scope", "forbidden")
        key.last_used_at = now
        await session.commit()
        await _bind_rls(session, org.id)
        return Principal(org=org, role="fde", scopes=scopes, via_api_key=True)
    token, via_cookie = None, False
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    elif request.cookies.get(ACCESS_COOKIE):
        token, via_cookie = request.cookies[ACCESS_COOKIE], True
    if token:
        if via_cookie and request.method not in ("GET", "HEAD", "OPTIONS"):
            if request.headers.get("x-fieldpulse-client") != "web":
                raise ApiError(403, "Missing client header", "csrf_check_failed")
        try:
            claims = decode_token(token, "access")
        except pyjwt.PyJWTError:
            raise ApiError(401, "Invalid or expired token", "invalid_token")
        sid = claims.get("sid") or ""
        if not sid:
            raise ApiError(401, "Session required", "session_revoked")
        sess = await session.get(UserSession, sid)
        if sess is None or sess.revoked_at is not None:
            raise ApiError(401, "Session revoked", "session_revoked")
        sess_exp = sess.expires_at.replace(tzinfo=timezone.utc) \
            if sess.expires_at.tzinfo is None else sess.expires_at
        if sess_exp <= utcnow() or sess.user_id != claims.get("sub") \
                or sess.org_id != claims.get("org_id"):
            raise ApiError(401, "Session revoked", "session_revoked")
        user = await session.get(User, claims.get("sub", ""))
        org = await session.get(Org, claims.get("org_id", ""))
        if user is None or org is None:
            raise ApiError(401, "Invalid or expired token", "invalid_token")
        membership = (await session.execute(select(Membership).where(
            Membership.org_id == org.id, Membership.user_id == user.id))).scalars().first()
        if membership is None:
            raise ApiError(403, "Not a member of this organization", "forbidden")
        await _bind_rls(session, org.id)
        return Principal(org=org, user=user, role=membership.role, session_id=sid)
    raise ApiError(401, "Authentication required", "unauthenticated")

def require_write(p: Principal) -> None:
    if p.via_api_key:
        if "write" not in p.scopes:
            raise ApiError(403, "API key lacks write scope", "forbidden")
    elif p.role not in WRITE_ROLES:
        raise ApiError(403, "Read-only role", "forbidden")

def require_approve(p: Principal) -> None:
    if p.via_api_key:
        if "write" not in p.scopes:
            raise ApiError(403, "API key lacks write scope", "forbidden")
    elif p.role not in APPROVE_ROLES:
        raise ApiError(403, "Requires owner or fde role", "forbidden")

def require_human_approve(p: Principal) -> None:
    """Billing / API-key management: human owner|fde only, never an API key."""
    if p.via_api_key or p.role not in APPROVE_ROLES:
        raise ApiError(403, "Requires owner or fde role", "forbidden")

def require_owner(p: Principal) -> None:
    if p.via_api_key or p.role != "owner":
        raise ApiError(403, "Requires owner role", "forbidden")

def require_scope(p: Principal, scope: str) -> None:
    if p.via_api_key:
        if scope not in p.scopes and "write" not in p.scopes:
            raise ApiError(403, f"API key lacks {scope} scope", "forbidden")
    elif p.role not in WRITE_ROLES:
        raise ApiError(403, "Read-only role", "forbidden")
