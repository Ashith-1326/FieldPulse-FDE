from __future__ import annotations
import re, secrets
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import jwt as pyjwt
from app.db import get_session
from app.deps import Principal, get_principal
from app.helpers import ApiError, audit, org_out, user_out
from app.models import Membership, Org, Subscription, User
from app.security import create_access_token, create_refresh_token, decode_token, hash_password, verify_password

router = APIRouter(tags=["auth"])

class RegisterIn(BaseModel):
    email: str; password: str = Field(min_length=8); org_name: str = Field(min_length=1)
class LoginIn(BaseModel):
    email: str; password: str; org_slug: str | None = None
class RefreshIn(BaseModel):
    refresh_token: str

def _auth_out(user: User, org: Org, role: str) -> dict:
    return {"access_token": create_access_token(user.id, org.id, role),
            "refresh_token": create_refresh_token(user.id, org.id, role),
            "user": user_out(user), "org": org_out(org), "role": role}

def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "org"
    return slug[:80]

@router.post("/auth/register")
async def register(body: RegisterIn, session: AsyncSession = Depends(get_session)):
    email = body.email.strip().lower()
    if "@" not in email:
        raise ApiError(422, "Invalid email", "validation_error")
    existing = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if existing:
        raise ApiError(409, "Email already registered", "email_taken")
    slug = slugify(body.org_name)
    if (await session.execute(select(Org).where(Org.slug == slug))).scalars().first():
        slug = f"{slug}-{secrets.token_hex(3)}"
    org = Org(name=body.org_name.strip(), slug=slug, plan="starter", sandbox=False)
    user = User(email=email, password_hash=hash_password(body.password))
    session.add_all([org, user]); await session.flush()
    session.add(Membership(org_id=org.id, user_id=user.id, role="owner"))
    session.add(Subscription(org_id=org.id, plan="starter", status="active"))
    audit(session, org.id, email, "org.created", "org", org.id, org.name)
    await session.commit()
    return _auth_out(user, org, "owner")

@router.post("/auth/login")
async def login(body: LoginIn, session: AsyncSession = Depends(get_session)):
    email = body.email.strip().lower()
    user = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if user is None or not verify_password(body.password, user.password_hash):
        raise ApiError(401, "Invalid email or password", "invalid_credentials")
    q = select(Membership, Org).join(Org, Org.id == Membership.org_id).where(Membership.user_id == user.id)
    if body.org_slug:
        q = q.where(Org.slug == body.org_slug)
    row = (await session.execute(q.order_by(Membership.created_at))).first()
    if row is None:
        raise ApiError(403, "No organization membership for this account", "forbidden")
    membership, org = row
    return _auth_out(user, org, membership.role)

@router.post("/auth/refresh")
async def refresh(body: RefreshIn, session: AsyncSession = Depends(get_session)):
    try:
        claims = decode_token(body.refresh_token, "refresh")
    except pyjwt.PyJWTError:
        raise ApiError(401, "Invalid or expired refresh token", "invalid_token")
    user = await session.get(User, claims.get("sub", ""))
    org = await session.get(Org, claims.get("org_id", ""))
    if user is None or org is None:
        raise ApiError(401, "Invalid or expired refresh token", "invalid_token")
    membership = (await session.execute(select(Membership).where(
        Membership.org_id == org.id, Membership.user_id == user.id))).scalars().first()
    if membership is None:
        raise ApiError(403, "Not a member of this organization", "forbidden")
    return {"access_token": create_access_token(user.id, org.id, membership.role),
            "refresh_token": create_refresh_token(user.id, org.id, membership.role)}

@router.get("/auth/me")
async def me(p: Principal = Depends(get_principal)):
    if p.user is None:
        raise ApiError(403, "API keys have no user profile", "forbidden")
    return {"user": user_out(p.user), "org": org_out(p.org), "role": p.role}
