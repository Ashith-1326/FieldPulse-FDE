from __future__ import annotations
import asyncio, logging
from fastapi import FastAPI, HTTPException, Request
from sqlalchemy.exc import IntegrityError
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from app.config import settings
from app.db import SessionLocal
from app.helpers import ApiError
from app.routers import admin, auth, core, deployments

import re as _re
class _RedactFilter(logging.Filter):
    _patterns = [_re.compile(r"(fp_[A-Za-z0-9_\-]{8,})"),
                 _re.compile(r"(?i)(password|secret|token|api[_-]?key|authorization|cookie)(\s*[:=]\s*)\S+"),
                 _re.compile(r"(?i)(bearer\s+)\S+"),
                 _re.compile(r"eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{5,}"),
                 _re.compile(r"rzp_(test|live)_[A-Za-z0-9]+"),
                 _re.compile(r"sk_(live|test)_[A-Za-z0-9]+"),
                 _re.compile(r"whsec_[A-Za-z0-9]+"),
                 _re.compile(r"(fp_(?:access|refresh)=)[^;\s]+")]
    def filter(self, record):
        msg = record.getMessage()
        for pat in self._patterns:
            msg = pat.sub(lambda m: (m.group(1) + m.group(2) + "[redacted]") if m.lastindex and m.lastindex >= 2 else "[redacted]", msg)
        record.msg, record.args = msg, ()
        return True
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
for _name in ("", "uvicorn", "uvicorn.error", "uvicorn.access"):
    for _h in logging.getLogger(_name).handlers:
        _h.addFilter(_RedactFilter())
_prod = settings.environment == "production"
app = FastAPI(title="FieldPulse FDE API", version=settings.version,
              docs_url=None if _prod else "/docs",
              redoc_url=None if _prod else "/redoc",
              openapi_url=None if _prod else "/openapi.json")
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins,
                   allow_credentials=True,
                   allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
                   allow_headers=["Authorization", "Content-Type", "X-API-Key", "X-Signature",
                                  "X-Timestamp", "X-FieldPulse-Client", "Idempotency-Key"])

MAX_BODY_BYTES = 512 * 1024
@app.middleware("http")
async def security_headers(request: Request, call_next):
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_BODY_BYTES:
        resp = JSONResponse(status_code=413, content={
            "detail": "Request body too large", "code": "payload_too_large"})
    else:
        resp = await call_next(request)
    resp.headers.setdefault("Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    resp.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "no-referrer")
    resp.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(self)")
    resp.headers.setdefault("Cache-Control", "no-store")
    return resp

@app.exception_handler(ApiError)
async def api_error_handler(_: Request, exc: ApiError):
    body = {"detail": exc.detail}
    if exc.code:
        body["code"] = exc.code
    return JSONResponse(status_code=exc.status_code, content=body)

@app.exception_handler(IntegrityError)
async def integrity_handler(_: Request, exc: IntegrityError):
    # Unique/FK races (duplicate webhook, seat race, slug race) are conflicts,
    # never 500s with driver detail.
    return JSONResponse(status_code=409, content={
        "detail": "Conflicting or duplicate resource", "code": "conflict"})

@app.exception_handler(HTTPException)
async def http_handler(_: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code,
                        content={"detail": str(exc.detail), "code": "http_error"})

@app.exception_handler(Exception)
async def unhandled_handler(request: Request, exc: Exception):
    logging.getLogger("fieldpulse.api").exception(
        "unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={
        "detail": "Internal server error", "code": "internal_error"})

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
        async def _ping_db():
            async with SessionLocal() as session:
                await session.execute(text("SELECT 1"))
        await asyncio.wait_for(_ping_db(), timeout=2)
    except Exception:
        db_status = "error"
    if settings.redis_url.startswith("memory://"):
        redis_status = "memory"
    else:
        try:
            import redis.asyncio as aioredis
            client = aioredis.from_url(settings.redis_url, socket_connect_timeout=2, socket_timeout=2)
            try:
                await asyncio.wait_for(client.ping(), timeout=2)
            finally:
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
