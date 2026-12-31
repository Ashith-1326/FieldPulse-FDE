"""2027-01 security audit fixes: sandbox lockout guards, chunked-body cap,
per-IP rate limiting on expensive endpoints."""
from __future__ import annotations

import pytest
from sqlalchemy import update

from conftest import BASE, auth, make_environment, register

WEB = {"X-FieldPulse-Client": "web"}


@pytest.mark.asyncio
async def test_sandbox_org_cannot_be_locked_or_mutated(client):
    owner = await register(client)
    tok = {**auth(owner["access_token"]), **WEB}
    env = await make_environment(client, owner["access_token"])
    # Flip the org to sandbox, as the seeded Sandbox Tenant is.
    from app.db import SessionLocal
    from app.models import Org
    async with SessionLocal() as session:
        await session.execute(update(Org).where(Org.id == owner["org"]["id"])
                              .values(sandbox=True))
        await session.commit()
    # Member management, MFA enrolment, billing profile, env deletion and
    # logout-all are blocked; normal reads and login still work.
    for method, path, payload in [
        ("POST", "/members", {"email": "x@example.com",
                              "password": "long-enough-123", "role": "owner"}),
        ("POST", "/auth/mfa/totp/enroll", None),
        ("POST", "/auth/logout-all", None),
        ("PUT", "/billing/profile", {"phone": "+919876543210"}),
        ("POST", "/billing/razorpay/order", {"plan": "growth", "confirm": True}),
    ]:
        r = await client.request(method, f"{BASE}{path}", headers=tok, json=payload)
        assert r.status_code == 403 and r.json().get("code") == "sandbox_restricted", \
            (method, path, r.status_code, r.text)
    r = await client.delete(f"{BASE}/environments/{env['id']}?confirm=true", headers=tok)
    assert r.status_code == 403 and r.json().get("code") == "sandbox_restricted", r.text
    # Demo login itself must keep working.
    login = await client.post(f"{BASE}/auth/login", headers=WEB, json={
        "email": owner["email"], "password": owner["password"]})
    assert login.status_code == 200, login.text
    me = await client.get(f"{BASE}/auth/me", headers=tok)
    assert me.status_code == 200, me.text


@pytest.mark.asyncio
async def test_chunked_body_over_cap_rejected(client):
    async def chunks():
        for _ in range(9):  # 9 x 64KiB > 512KiB cap, no Content-Length
            yield b"x" * (64 * 1024)
    r = await client.post(f"{BASE}/auth/login", content=chunks(),
                          headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json().get("code") == "payload_too_large", r.text
    assert r.headers.get("x-content-type-options") == "nosniff"


@pytest.mark.asyncio
async def test_billing_endpoint_rate_limited(client):
    owner = await register(client)
    tok = {**auth(owner["access_token"]), **WEB}
    statuses = []
    for _ in range(35):
        r = await client.post(f"{BASE}/billing/checkout", headers=tok,
                              json={"plan": "growth", "confirm": True})
        statuses.append(r.status_code)
        if r.status_code == 429:
            assert r.headers.get("retry-after")
            break
    assert 429 in statuses, statuses
