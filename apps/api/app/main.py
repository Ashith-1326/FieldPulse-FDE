from __future__ import annotations
import logging
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from app.config import settings
from app.db import SessionLocal
from app.helpers import ApiError
from app.routers import admin, auth, core, deployments

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
app = FastAPI(title="FieldPulse FDE API", version=settings.version)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins,
                   allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

@app.exception_handler(ApiError)
async def api_error_handler(_: Request, exc: ApiError):
    body = {"detail": exc.detail}
    if exc.code:
        body["code"] = exc.code
    return JSONResponse(status_code=exc.status_code, content=body)

@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else {}
    loc = ".".join(str(x) for x in first.get("loc", []) if x != "body")
    return JSONResponse(status_code=422, content={
        "detail": f"{loc}: {first.get('msg', 'validation error')}".strip(": "),
        "code": "validation_error"})

async def _healthz():
    return {"status": "ok", "version": settings.version}

async def _readyz():
    db_status, redis_status = "ok", "memory"
    try:
        async with SessionLocal() as session:
            await session.execute(text("SELECT 1"))
    except Exception:
        db_status = "error"
    if settings.redis_url.startswith("memory://"):
        redis_status = "memory"
    else:
        try:
            import redis.asyncio as aioredis
            client = aioredis.from_url(settings.redis_url, socket_connect_timeout=2, socket_timeout=2)
            await client.ping()
            await client.aclose()
            redis_status = "ok"
        except Exception:
            redis_status = "error"
    status = "ok" if db_status == "ok" and redis_status in ("ok", "memory") else "degraded"
    return JSONResponse(status_code=200 if status == "ok" else 503,
                        content={"status": status, "db": db_status, "redis": redis_status})

app.add_api_route("/healthz", _healthz, methods=["GET"], tags=["health"])
app.add_api_route("/readyz", _readyz, methods=["GET"], tags=["health"])
app.add_api_route("/api/v1/healthz", _healthz, methods=["GET"], tags=["health"])
app.add_api_route("/api/v1/readyz", _readyz, methods=["GET"], tags=["health"])
for module in (auth, core, deployments, admin):
    app.include_router(module.router, prefix="/api/v1")
