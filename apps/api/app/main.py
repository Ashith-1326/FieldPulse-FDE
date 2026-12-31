from __future__ import annotations
import asyncio, logging, time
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

# In-memory fixed-window rate limits (single free-tier instance; the DB-backed
# per-email login backoff in routers/auth.py remains the stricter control).
# Limits are per client IP per minute and deliberately generous for shared
# NAT / recruiter traffic: they stop burst abuse of expensive or
# unauthenticated endpoints, not normal use.
_RATE_RULES = [
    (("POST", "/api/v1/auth/login"), "auth", 120),
    (("POST", "/api/v1/auth/register"), "auth", 120),
    (("POST", "/api/v1/auth/mfa/challenge"), "auth", 120),
    (("POST", "/api/v1/auth/refresh"), "auth", 120),
    (("POST", "/api/v1/billing/checkout"), "billing", 30),
    (("POST", "/api/v1/billing/portal"), "billing", 30),
    (("POST", "/api/v1/billing/razorpay/order"), "billing", 30),
    (("POST", "/api/v1/billing/razorpay/verify"), "billing", 30),
    (("POST", "/api/v1/billing/webhook"), "webhook", 120),
    (("POST", "/api/v1/billing/razorpay/webhook"), "webhook", 120),
    (("POST", "/api/v1/incidents/sweep"), "expensive", 60),
    (("GET", "/api/v1/audit/verify"), "expensive", 60),
]
_rate_buckets: dict[str, tuple[float, int]] = {}

def _rate_limit_for(method: str, path: str) -> tuple[str, int] | None:
    for (m, p), bucket, limit in _RATE_RULES:
        if method == m and path == p:
            return bucket, limit
    if method == "POST" and path.startswith("/api/v1/ingest/"):
        return "ingest", 600
    if method == "POST" and path.endswith("/bundle"):
        return "expensive", 60
    if method == "POST" and "/auth/mfa/totp/" in path:
        return "auth", 120
    return None

def _client_ip(scope) -> str:
    if settings.trust_proxy:
        for name, value in scope.get("headers", []):
            if name == b"x-forwarded-for" and value:
                return value.decode("latin-1").split(",")[0].strip()
    client = scope.get("client")
    return client[0] if client else "unknown"

class BodyAndRateLimitMiddleware:
    """Pure-ASGI guard: (1) enforce MAX_BODY_BYTES on the actual streamed
    body, not just Content-Length (chunked requests have no length header
    and previously bypassed the cap); (2) per-IP rate limits above.
    Bodies are buffered up to the cap and replayed — every endpoint here
    takes small JSON, so this is not a streaming-upload path."""

    def __init__(self, app):
        self.app = app

    async def _reject(self, scope, send, status, detail, code, extra=None):
        resp = JSONResponse(status_code=status,
                            content={"detail": detail, "code": code})
        resp.headers["Content-Security-Policy"] = \
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Cache-Control"] = "no-store"
        for k, v in (extra or {}).items():
            resp.headers[k] = v
        await resp(scope, _empty_receive, send)

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)
        method, path = scope.get("method", ""), scope.get("path", "")
        rule = _rate_limit_for(method, path)
        if rule is not None:
            bucket, limit = rule
            now = time.monotonic()
            if len(_rate_buckets) > 10000:  # bound memory under IP churn
                for k in [k for k, (start, _) in _rate_buckets.items()
                          if now - start >= 60]:
                    del _rate_buckets[k]
            key = f"{bucket}|{_client_ip(scope)}"
            start, count = _rate_buckets.get(key, (now, 0))
            if now - start >= 60:
                start, count = now, 0
            count += 1
            _rate_buckets[key] = (start, count)
            if count > limit:
                retry = max(1, int(60 - (now - start)))
                return await self._reject(
                    scope, send, 429, "Too many requests; try again later",
                    "rate_limited", {"Retry-After": str(retry)})
        if method not in ("POST", "PUT", "PATCH", "DELETE"):
            return await self.app(scope, receive, send)
        messages, total = [], 0
        while True:
            message = await receive()
            messages.append(message)
            if message["type"] == "http.request":
                total += len(message.get("body", b""))
                if total > MAX_BODY_BYTES:
                    return await self._reject(
                        scope, send, 413, "Request body too large",
                        "payload_too_large")
                if not message.get("more_body"):
                    break
            else:  # http.disconnect etc.
                break
        replay = iter(messages)

        async def _replay():
            try:
                return next(replay)
            except StopIteration:
                return {"type": "http.disconnect"}

        return await self.app(scope, _replay, send)

async def _empty_receive():
    return {"type": "http.disconnect"}

app.add_middleware(BodyAndRateLimitMiddleware)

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
