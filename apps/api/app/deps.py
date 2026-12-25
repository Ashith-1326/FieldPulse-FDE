"""Auth dependencies: JWT (org+role) or X-API-Key fp_... (org+scopes). Org isolation enforced here + per-query."""
from __future__ import annotations
import hmac
from dataclasses import dataclass, field
from fastapi import Depends, Header, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import jwt as pyjwt
from app.db import get_session
from app.helpers import APPROVE_ROLES, WRITE_ROLES, ApiError
from app.models import ApiKey, Membership, Org, User, utcnow
from app.security import decode_token, parse_api_key_prefix, sha256_hex

@dataclass
class Principal:
    org: Org
    user: User | None = None
    role: str = "viewer"
    scopes: list[str] = field(default_factory=list)
    via_api_key: bool = False
    @property
    def actor(self) -> str:
        return self.user.email if self.user else "api-key"

async def get_principal(request: Request, session: AsyncSession = Depends(get_session),
                        authorization: str | None = Header(default=None),
                        x_api_key: str | None = Header(default=None)) -> Principal:
    if x_api_key:
        prefix = parse_api_key_prefix(x_api_key)
        if not prefix:
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        key = (await session.execute(select(ApiKey).where(ApiKey.prefix == prefix))).scalars().first()
        if key is None or not hmac.compare_digest(key.key_hash, sha256_hex(x_api_key)):
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        org = await session.get(Org, key.org_id)
        if org is None:
            raise ApiError(401, "Invalid API key", "invalid_api_key")
        key.last_used_at = utcnow()
        await session.commit()
        # API keys act with fde-equivalent role bounded by scopes (checked per endpoint)
        return Principal(org=org, role="fde", scopes=list(key.scopes or []), via_api_key=True)
    if authorization and authorization.lower().startswith("bearer "):
        try:
            claims = decode_token(authorization[7:].strip(), "access")
        except pyjwt.PyJWTError:
            raise ApiError(401, "Invalid or expired token", "invalid_token")
        user = await session.get(User, claims.get("sub", ""))
        org = await session.get(Org, claims.get("org_id", ""))
        if user is None or org is None:
            raise ApiError(401, "Invalid or expired token", "invalid_token")
        membership = (await session.execute(select(Membership).where(
            Membership.org_id == org.id, Membership.user_id == user.id))).scalars().first()
        if membership is None:
            raise ApiError(403, "Not a member of this organization", "forbidden")
        return Principal(org=org, user=user, role=membership.role)
    raise ApiError(401, "Authentication required", "unauthenticated")

def require_write(p: Principal) -> None:
    if p.via_api_key:
        if not ({"write", "ingest"} & set(p.scopes)):
            raise ApiError(403, "API key lacks write scope", "forbidden")
    elif p.role not in WRITE_ROLES:
        raise ApiError(403, "Read-only role", "forbidden")

def require_approve(p: Principal) -> None:
    if p.via_api_key:
        if "write" not in p.scopes:
            raise ApiError(403, "API key lacks write scope", "forbidden")
    elif p.role not in APPROVE_ROLES:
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
