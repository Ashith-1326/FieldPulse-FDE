"""Contract tests for FieldPulse FDE API.

Runs the real FastAPI app in-process via httpx ASGITransport against a
throwaway SQLite database and in-memory Redis. Environment is set BEFORE
the app is imported so settings pick up test values. No Stripe keys are
set: billing must degrade to 503 and unsigned webhooks must fail closed.
"""
from __future__ import annotations

import os
import sys
import tempfile
import uuid
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

ROOT = Path(__file__).resolve().parents[1]
API_DIR = ROOT / "apps" / "api"

_tmp = tempfile.mkdtemp(prefix="fieldpulse-tests-")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_tmp}/test.db")
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/test.db"
os.environ["REDIS_URL"] = "memory://"
os.environ["JWT_SECRET"] = "test-jwt-secret-not-for-production"
import base64 as _b64
os.environ["CONNECTOR_ENCRYPTION_KEY"] = _b64.b64encode(b"t" * 32).decode()
os.environ["CORS_ORIGINS"] = "http://localhost:3000"
for _k in (
    "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET",
    "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_STARTER",
    "STRIPE_PRICE_GROWTH", "STRIPE_PRICE_ENTERPRISE",
    "BUNDLE_SIGNING_PRIVATE_KEY", "INGEST_SIGNING_SECRET",
):
    os.environ[_k] = ""

if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))


def _load_app():
    """Find the ASGI app wherever the API package exposes it."""
    import importlib

    candidates = ["app.main", "main", "app.app", "app"]
    last_err: Exception | None = None
    for name in candidates:
        try:
            mod = importlib.import_module(name)
        except Exception as exc:  # noqa: BLE001 - discovery
            last_err = exc
            continue
        app = getattr(mod, "app", None)
        if app is not None and hasattr(app, "routes"):
            return app
        factory = getattr(mod, "create_app", None)
        if callable(factory):
            return factory()
    raise RuntimeError(f"Could not import FieldPulse API app from {API_DIR}: {last_err}")


def _create_tables(app) -> None:
    """Create schema via SQLAlchemy metadata if discoverable.

    Apps that migrate/seed in their lifespan handler also work: the
    client fixture runs lifespan startup before yielding.
    """
    import importlib

    # Import model modules so metadata is populated.
    for name in ("app.models", "app.db", "app.database", "models", "db", "database"):
        try:
            importlib.import_module(name)
        except Exception:  # noqa: BLE001
            pass

    engine = None
    metadatas = []
    for mod in list(sys.modules.values()):
        if mod is None:
            continue
        base = getattr(mod, "Base", None)
        md = getattr(base, "metadata", None) if base is not None else None
        if md is not None and getattr(md, "tables", None):
            if md not in metadatas:
                metadatas.append(md)
        eng = getattr(mod, "engine", None)
        # Only reuse a *sync* engine; async engines can't run create_all.
        if eng is not None and engine is None and type(eng).__name__ == "Engine":
            engine = eng

    if not metadatas:
        return  # lifespan/alembic will handle it
    if engine is None:
        from sqlalchemy import create_engine

        url = os.environ["DATABASE_URL"]
        for async_driver in ("+aiosqlite", "+asyncpg"):
            url = url.replace(async_driver, "")
        connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
        engine = create_engine(url, connect_args=connect_args)
    for md in metadatas:
        md.create_all(bind=engine)


APP = _load_app()
_create_tables(APP)

BASE = "/api/v1"


@pytest_asyncio.fixture(scope="session")
async def client():
    transport = ASGITransport(app=APP)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        # Run lifespan/startup so migrations + seed execute if the app
        # relies on them (ASGITransport alone does not).
        lifespan_ctx = None
        try:
            lifespan_ctx = APP.router.lifespan_context(APP)
            await lifespan_ctx.__aenter__()
        except Exception:  # noqa: BLE001 - tables already created above
            lifespan_ctx = None
        try:
            yield c
        finally:
            if lifespan_ctx is not None:
                try:
                    await lifespan_ctx.__aexit__(None, None, None)
                except Exception:  # noqa: BLE001
                    pass


def uniq(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


async def register(client: AsyncClient, org_name: str | None = None) -> dict:
    email = f"{uniq('user')}@example.com"
    resp = await client.post(
        f"{BASE}/auth/register",
        json={
            "email": email,
            "password": "correct-horse-battery-staple",
            "org_name": org_name or uniq("Org"),
        },
    )
    assert resp.status_code in (200, 201), resp.text
    data = resp.json()
    assert data.get("access_token"), data
    return {"email": email, "password": "correct-horse-battery-staple", **data}


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def make_environment(client: AsyncClient, token: str, **over) -> dict:
    payload = {
        "name": uniq("env"),
        "client_name": "Acme Client",
        "kind": "production",
        "connector_type": "https",
        "connector_endpoint": "https://connector.invalid/hook",  # .invalid: SSRF guard tolerates unresolved at config time
        "sla_target_pct": 99.9,
        "current_version": "1.0.0",
    }
    payload.update(over)
    resp = await client.post(f"{BASE}/environments", json=payload, headers=auth(token))
    assert resp.status_code in (200, 201), resp.text
    return resp.json()


async def make_runbook(client: AsyncClient, token: str) -> dict:
    resp = await client.post(
        f"{BASE}/runbooks",
        json={
            "name": uniq("runbook"),
            "description": "Standard promotion runbook",
            "steps": [
                {"order": 1, "title": "Pre-checks", "kind": "check"},
                {"order": 2, "title": "Deploy", "kind": "deploy", "command": "deploy --now"},
                {"order": 3, "title": "Verify health", "kind": "verify"},
                {"order": 4, "title": "Notify client", "kind": "notify"},
            ],
        },
        headers=auth(token),
    )
    assert resp.status_code in (200, 201), resp.text
    return resp.json()


def as_list(data) -> list:
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ("items", "results", "data"):
            if isinstance(data.get(key), list):
                return data[key]
    raise AssertionError(f"Expected a list payload, got: {data!r}")
