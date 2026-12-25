"""Cookie sessions (HttpOnly, Secure, SameSite=Strict), rotating refresh with
server-side revocation + reuse detection, Argon2id, progressive login backoff,
optional TOTP MFA. Bearer access token is also returned for non-browser API
clients; the web app never stores tokens (cookies only)."""
from __future__ import annotations
import hashlib, re, secrets
from datetime import timedelta, timezone
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
import jwt as pyjwt
from app.config import settings
from app.crypto import decrypt_secret, encrypt_secret
from app.db import get_session
from app.deps import ACCESS_COOKIE, REFRESH_COOKIE, Principal, get_principal
from app.helpers import ApiError, StrictModel, audit, org_out, user_out
from app.models import LoginAttempt, Membership, Org, Subscription, User, UserSession, uid, utcnow
from app.security import (create_access_token, create_mfa_token, decode_token, hash_password,
                          hibp_breached, password_needs_rehash, password_policy_error,
                          sha256_hex, verify_password)
from app.totp import (hash_recovery_code, new_recovery_codes, new_totp_secret,
                      provisioning_uri, verify_totp)

router = APIRouter(tags=["auth"])

class RegisterIn(StrictModel):
    email: str = Field(max_length=320); password: str = Field(min_length=10, max_length=256)
    org_name: str = Field(min_length=1, max_length=200)
class LoginIn(StrictModel):
    email: str = Field(max_length=320); password: str = Field(max_length=256)
    org_slug: str | None = None; totp_code: str | None = None
class MfaChallengeIn(StrictModel):
    mfa_token: str; code: str = Field(min_length=6, max_length=32)
class TotpVerifyIn(StrictModel):
    code: str = Field(min_length=6, max_length=6)
class TotpDisableIn(StrictModel):
    password: str; code: str

def slugify(name: str) -> str:
    return (re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "org")[:80]

def _client_ip(request: Request) -> str:
    if settings.trust_proxy:
        fwd = request.headers.get("x-forwarded-for", "")
        if fwd:
            return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"

async def _check_backoff(session: AsyncSession, request: Request, email: str) -> str:
    key = sha256_hex(f"{_client_ip(request)}|{email}")
    row = await session.get(LoginAttempt, key)
    if row and row.locked_until:
        locked = row.locked_until.replace(tzinfo=timezone.utc) if row.locked_until.tzinfo is None else row.locked_until
        if locked > utcnow():
            raise ApiError(429, "Too many failed attempts; try again later", "rate_limited")
    return key

async def _record_failure(session: AsyncSession, key: str) -> None:
    row = await session.get(LoginAttempt, key)
    if row is None:
        row = LoginAttempt(key_hash=key, failures=0); session.add(row)
    row.failures += 1
    if row.failures >= 4:  # progressive: 2s, 4s, 8s ... capped 15m
        row.locked_until = utcnow() + timedelta(seconds=min(2 ** (row.failures - 3), 900))
    await session.commit()

async def _clear_failures(session: AsyncSession, key: str) -> None:
    row = await session.get(LoginAttempt, key)
    if row:
        await session.delete(row)

def _set_cookies(resp: Response, access: str, refresh_plain: str) -> None:
    secure = settings.secure_cookies
    resp.set_cookie(ACCESS_COOKIE, access, max_age=settings.jwt_access_minutes * 60,
                    httponly=True, secure=secure, samesite="strict", path="/")
    resp.set_cookie(REFRESH_COOKIE, refresh_plain, max_age=settings.jwt_refresh_days * 86400,
                    httponly=True, secure=secure, samesite="strict", path="/api/v1/auth")

def _clear_cookies(resp: Response) -> None:
    resp.delete_cookie(ACCESS_COOKIE, path="/")
    resp.delete_cookie(REFRESH_COOKIE, path="/api/v1/auth")

async def _issue_session(session: AsyncSession, user: User, org: Org, role: str,
                         family_id: str | None = None) -> tuple[str, str, UserSession]:
    refresh_plain = secrets.token_urlsafe(48)
    sess = UserSession(user_id=user.id, org_id=org.id, family_id=family_id or uid(),
                       refresh_hash=sha256_hex(refresh_plain),
                       expires_at=utcnow() + timedelta(days=settings.jwt_refresh_days))
    session.add(sess); await session.flush()
    access = create_access_token(user.id, org.id, role, sid=sess.id)
    return access, refresh_plain, sess

async def _auth_response(session: AsyncSession, user: User, org: Org, role: str) -> JSONResponse:
    access, refresh_plain, _ = await _issue_session(session, user, org, role)
    await session.commit()
    resp = JSONResponse({"access_token": access, "token_type": "bearer",
                         "expires_in": settings.jwt_access_minutes * 60,
                         "user": user_out(user), "org": org_out(org), "role": role,
                         "mfa_enabled": bool(user.totp_enabled)})
    _set_cookies(resp, access, refresh_plain)
    return resp

@router.post("/auth/register", status_code=201)
async def register(body: RegisterIn, request: Request, session: AsyncSession = Depends(get_session)):
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise ApiError(422, "Invalid email", "validation_error")
    err = password_policy_error(body.password, email)
    if err:
        raise ApiError(422, err, "weak_password")
    if await hibp_breached(body.password):
        raise ApiError(422, "Password appears in known breaches; choose another", "weak_password")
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
    await session.flush()
    return await _auth_response(session, user, org, "owner")

async def _membership_org(session: AsyncSession, user: User, org_slug: str | None):
    q = select(Membership, Org).join(Org, Org.id == Membership.org_id).where(Membership.user_id == user.id)
    if org_slug:
        q = q.where(Org.slug == org_slug)
    row = (await session.execute(q.order_by(Membership.created_at))).first()
    if row is None:
        raise ApiError(403, "No organization membership for this account", "forbidden")
    return row

@router.post("/auth/login")
async def login(body: LoginIn, request: Request, session: AsyncSession = Depends(get_session)):
    email = body.email.strip().lower()
    key = await _check_backoff(session, request, email)
    user = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if user is None or not verify_password(body.password, user.password_hash):
        await _record_failure(session, key)
        raise ApiError(401, "Invalid email or password", "invalid_credentials")
    membership, org = await _membership_org(session, user, body.org_slug)
    if user.totp_enabled and not body.totp_code:
        await _clear_failures(session, key); await session.commit()
        return {"mfa_required": True, "mfa_token": create_mfa_token(user.id, org.id)}
    if user.totp_enabled and not verify_totp(decrypt_secret(user.totp_secret_enc or ""), body.totp_code or ""):
        await _record_failure(session, key)
        raise ApiError(401, "Invalid MFA code", "invalid_mfa")
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    await _clear_failures(session, key)
    audit(session, org.id, email, "auth.login", "user", user.id, "")
    await session.flush()
    return await _auth_response(session, user, org, membership.role)

@router.post("/auth/mfa/challenge")
async def mfa_challenge(body: MfaChallengeIn, session: AsyncSession = Depends(get_session)):
    try:
        claims = decode_token(body.mfa_token, "mfa")
    except pyjwt.PyJWTError:
        raise ApiError(401, "Invalid or expired MFA challenge", "invalid_token")
    user = await session.get(User, claims.get("sub", ""))
    org = await session.get(Org, claims.get("org_id", ""))
    if user is None or org is None or not user.totp_enabled:
        raise ApiError(401, "Invalid or expired MFA challenge", "invalid_token")
    code_ok = verify_totp(decrypt_secret(user.totp_secret_enc or ""), body.code)
    if not code_ok:  # recovery code, single use
        hashed = hash_recovery_code(body.code)
        codes = list(user.recovery_code_hashes or [])
        if hashed in codes:
            codes.remove(hashed); user.recovery_code_hashes = codes; code_ok = True
    if not code_ok:
        raise ApiError(401, "Invalid MFA code", "invalid_mfa")
    membership, org = await _membership_org(session, user, org.slug)
    audit(session, org.id, user.email, "auth.mfa_login", "user", user.id, "")
    await session.flush()
    return await _auth_response(session, user, org, membership.role)

@router.post("/auth/refresh")
async def refresh(request: Request, session: AsyncSession = Depends(get_session)):
    if request.headers.get("x-fieldpulse-client") != "web" and not request.headers.get("authorization"):
        raise ApiError(403, "Missing client header", "csrf_check_failed")
    plain = request.cookies.get(REFRESH_COOKIE, "")
    if not plain:
        raise ApiError(401, "No refresh cookie", "invalid_token")
    sess = (await session.execute(select(UserSession).where(
        UserSession.refresh_hash == sha256_hex(plain)))).scalars().first()
    if sess is None:
        raise ApiError(401, "Invalid refresh token", "invalid_token")
    exp = sess.expires_at.replace(tzinfo=timezone.utc) if sess.expires_at.tzinfo is None else sess.expires_at
    if sess.revoked_at is not None:
        # Reuse of a rotated/revoked token: kill the whole family.
        await session.execute(update(UserSession).where(
            UserSession.family_id == sess.family_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=utcnow()))
        await session.commit()
        raise ApiError(401, "Refresh token reuse detected; session family revoked", "session_revoked")
    if exp <= utcnow():
        raise ApiError(401, "Refresh token expired", "invalid_token")
    user = await session.get(User, sess.user_id)
    org = await session.get(Org, sess.org_id)
    if user is None or org is None:
        raise ApiError(401, "Invalid refresh token", "invalid_token")
    membership = (await session.execute(select(Membership).where(
        Membership.org_id == org.id, Membership.user_id == user.id))).scalars().first()
    if membership is None:
        raise ApiError(403, "Not a member of this organization", "forbidden")
    access, refresh_plain, new_sess = await _issue_session(session, user, org, membership.role, sess.family_id)
    sess.revoked_at = utcnow(); sess.replaced_by = new_sess.id; sess.last_used_at = utcnow()
    await session.commit()
    resp = JSONResponse({"access_token": access, "token_type": "bearer",
                         "expires_in": settings.jwt_access_minutes * 60})
    _set_cookies(resp, access, refresh_plain)
    return resp

@router.post("/auth/logout")
async def logout(request: Request, session: AsyncSession = Depends(get_session)):
    plain = request.cookies.get(REFRESH_COOKIE, "")
    if plain:
        sess = (await session.execute(select(UserSession).where(
            UserSession.refresh_hash == sha256_hex(plain)))).scalars().first()
        if sess and sess.revoked_at is None:
            sess.revoked_at = utcnow(); await session.commit()
    resp = JSONResponse({"logged_out": True}); _clear_cookies(resp); return resp

@router.post("/auth/logout-all")
async def logout_all(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    if p.user is None:
        raise ApiError(403, "API keys have no sessions", "forbidden")
    await session.execute(update(UserSession).where(
        UserSession.user_id == p.user.id, UserSession.revoked_at.is_(None)).values(revoked_at=utcnow()))
    audit(session, p.org.id, p.actor, "auth.logout_all", "user", p.user.id, "")
    await session.commit()
    resp = JSONResponse({"logged_out": True, "scope": "all"}); _clear_cookies(resp); return resp

@router.get("/auth/me")
async def me(p: Principal = Depends(get_principal)):
    if p.user is None:
        raise ApiError(403, "API keys have no user profile", "forbidden")
    return {"user": user_out(p.user), "org": org_out(p.org), "role": p.role,
            "mfa_enabled": bool(p.user.totp_enabled)}

@router.post("/auth/mfa/totp/enroll")
async def totp_enroll(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    if p.user is None:
        raise ApiError(403, "API keys cannot enroll MFA", "forbidden")
    secret = new_totp_secret()
    p.user.totp_secret_enc = encrypt_secret(secret)
    p.user.totp_enabled = False
    audit(session, p.org.id, p.actor, "auth.mfa_enroll_started", "user", p.user.id, "")
    await session.commit()
    return {"secret": secret, "otpauth_uri": provisioning_uri(secret, p.user.email),
            "note": "Shown once. Confirm with a code from your authenticator app."}

@router.post("/auth/mfa/totp/verify")
async def totp_verify(body: TotpVerifyIn, session: AsyncSession = Depends(get_session),
                      p: Principal = Depends(get_principal)):
    if p.user is None or not p.user.totp_secret_enc:
        raise ApiError(409, "Start MFA enrollment first", "mfa_not_started")
    if not verify_totp(decrypt_secret(p.user.totp_secret_enc), body.code):
        raise ApiError(401, "Invalid MFA code", "invalid_mfa")
    codes = new_recovery_codes()
    p.user.totp_enabled = True
    p.user.recovery_code_hashes = [hash_recovery_code(c) for c in codes]
    audit(session, p.org.id, p.actor, "auth.mfa_enabled", "user", p.user.id, "")
    await session.commit()
    return {"mfa_enabled": True, "recovery_codes": codes,
            "note": "Recovery codes shown once; store them offline."}

@router.post("/auth/mfa/totp/disable")
async def totp_disable(body: TotpDisableIn, session: AsyncSession = Depends(get_session),
                       p: Principal = Depends(get_principal)):
    if p.user is None:
        raise ApiError(403, "API keys cannot disable MFA", "forbidden")
    if not verify_password(body.password, p.user.password_hash) or not verify_totp(
            decrypt_secret(p.user.totp_secret_enc or ""), body.code):
        raise ApiError(401, "Invalid password or MFA code", "invalid_credentials")
    p.user.totp_enabled = False; p.user.totp_secret_enc = None; p.user.recovery_code_hashes = []
    audit(session, p.org.id, p.actor, "auth.mfa_disabled", "user", p.user.id, "")
    await session.commit()
    return {"mfa_enabled": False}
