"""Environment-driven settings (see packages/contracts/CONTRACTS.md)."""
from __future__ import annotations
import logging, os
from dataclasses import dataclass, field
from functools import lru_cache
log = logging.getLogger("fieldpulse.config")

def normalize_database_url(url: str) -> str:
    # Neon/Supabase URLs carry libpq params asyncpg rejects; strip + use ssl arg.
    if "sslmode=" in url or "channel_binding=" in url:
        from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
        parts = urlsplit(url)
        q = [(k, v) for k, v in parse_qsl(parts.query) if k not in ("sslmode", "channel_binding")]
        url = urlunsplit(parts._replace(query=urlencode(q)))
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://"):]
    elif url.startswith("sqlite://") and "+aiosqlite" not in url:
        url = "sqlite+aiosqlite://" + url[len("sqlite://"):]
    return url

@dataclass(frozen=True)
class Settings:
    database_url: str = "sqlite+aiosqlite:///./fieldpulse.db"
    redis_url: str = "memory://"
    jwt_secret: str = "dev-insecure-secret-change-me"
    jwt_access_minutes: int = 15
    jwt_refresh_days: int = 30
    cors_origins_extra: tuple[str, ...] = field(default_factory=tuple)
    razorpay_key_id: str = ""
    razorpay_key_secret: str = ""
    razorpay_webhook_secret: str = ""
    seller_state_code: str = "KA"
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_prices: tuple[tuple[str, str], ...] = ()
    bundle_signing_private_key: str = ""
    ingest_signing_secret: str = ""
    app_url: str = "http://localhost:3000"
    connector_encryption_key: str = ""
    cookie_secure: bool | None = None
    hibp_check: bool = False
    trust_proxy: bool = False
    environment: str = "development"
    port: int = 8000
    version: str = "1.0.0"
    @property
    def cors_origins(self) -> list[str]:
        # Localhost origins are dev-only; "*" is never honoured with credentials.
        origins = [] if self.environment == "production" else \
            ["http://localhost:3000", "http://127.0.0.1:3000"]
        origins.append(self.app_url.rstrip("/"))
        origins += [o.rstrip("/") for o in self.cors_origins_extra if o and o.strip() != "*"]
        origins = list(dict.fromkeys(o for o in origins if o and o != "*"))
        if self.environment == "production":
            origins = [o for o in origins
                       if "://localhost" not in o and "://127.0.0.1" not in o]
        return origins
    @property
    def db_connect_args(self) -> dict:
        if self.database_url.startswith("sqlite"):
            return {"check_same_thread": False}
        if "neon.tech" in self.database_url or "supabase" in self.database_url:
            return {"ssl": True}
        return {}
    @property
    def secure_cookies(self) -> bool:
        if self.cookie_secure is not None:
            return self.cookie_secure
        return self.app_url.startswith("https://") or self.environment == "production"
    @property
    def razorpay_configured(self) -> bool:
        return bool(self.razorpay_key_id and self.razorpay_key_secret)
    @property
    def billing_configured(self) -> bool:
        return self.razorpay_configured or bool(self.stripe_secret_key)
    def stripe_price(self, plan: str) -> str:
        return dict(self.stripe_prices).get(plan, "")

def _load() -> Settings:
    env = os.environ
    environment = env.get("ENVIRONMENT", "production" if env.get("RENDER") else "development")
    jwt_secret = env.get("JWT_SECRET", "")
    if environment == "production" and (len(jwt_secret) < 32
            or jwt_secret == "dev-insecure-secret-change-me"):
        raise RuntimeError("JWT_SECRET must be set to >=32 chars in production")
    if not jwt_secret:
        log.warning("JWT_SECRET unset — using insecure dev secret. Set JWT_SECRET in production.")
        jwt_secret = "dev-insecure-secret-change-me"
    return Settings(
        database_url=normalize_database_url(env.get("DATABASE_URL", "sqlite+aiosqlite:///./fieldpulse.db")),
        redis_url=env.get("REDIS_URL", "memory://") or "memory://",
        jwt_secret=jwt_secret,
        jwt_access_minutes=min(1440, max(1, int(env.get("JWT_ACCESS_MINUTES", "15") or "15"))),
        jwt_refresh_days=min(90, max(1, int(env.get("JWT_REFRESH_DAYS", "30") or "30"))),
        cors_origins_extra=tuple(o.strip() for o in env.get("CORS_ORIGINS", "").split(",") if o.strip()),
        razorpay_key_id=env.get("RAZORPAY_KEY_ID", ""),
        razorpay_key_secret=env.get("RAZORPAY_KEY_SECRET", ""),
        razorpay_webhook_secret=env.get("RAZORPAY_WEBHOOK_SECRET", ""),
        seller_state_code=env.get("SELLER_STATE_CODE", "KA"),
        stripe_secret_key=env.get("STRIPE_SECRET_KEY", ""),
        stripe_webhook_secret=env.get("STRIPE_WEBHOOK_SECRET", ""),
        stripe_prices=tuple((p, env.get(f"STRIPE_PRICE_{p.upper()}", "")) for p in ("starter", "growth", "enterprise")),
        bundle_signing_private_key=env.get("BUNDLE_SIGNING_PRIVATE_KEY", ""),
        ingest_signing_secret=env.get("INGEST_SIGNING_SECRET", ""),
        app_url=env.get("APP_URL", env.get("RENDER_EXTERNAL_URL", "http://localhost:3000")),
        port=int(env.get("PORT", "8000") or "8000"),
        connector_encryption_key=env.get("CONNECTOR_ENCRYPTION_KEY", ""),
        cookie_secure=(env["COOKIE_SECURE"].lower() in ("1", "true", "yes")) if "COOKIE_SECURE" in env else None,
        hibp_check=env.get("HIBP_CHECK", "").lower() in ("1", "true", "yes"),
        trust_proxy=env.get("TRUST_PROXY", "").lower() in ("1", "true", "yes"),
        environment=environment,
    )

@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return _load()
settings = get_settings()
