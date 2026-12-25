"""PBKDF2 passwords, JWT access/refresh, fp_ API keys, Ed25519 bundle signing."""
from __future__ import annotations
import base64, hashlib, hmac, logging, secrets
from datetime import datetime, timedelta, timezone
import jwt
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives import serialization
from app.config import settings
log = logging.getLogger("fieldpulse.security")
PBKDF2_ITERATIONS = 600_000

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return "pbkdf2_sha256${}${}${}".format(PBKDF2_ITERATIONS, base64.b64encode(salt).decode(), base64.b64encode(digest).decode())

def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, iterations, salt_b64, digest_b64 = stored.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), base64.b64decode(salt_b64), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)

def _token(user_id: str, org_id: str, role: str, kind: str, ttl: timedelta) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({"sub": user_id, "org_id": org_id, "role": role, "iat": now,
                       "exp": now + ttl, "type": kind, "jti": secrets.token_hex(8)},
                      settings.jwt_secret, algorithm="HS256")

def create_access_token(user_id: str, org_id: str, role: str) -> str:
    return _token(user_id, org_id, role, "access", timedelta(minutes=settings.jwt_access_minutes))
def create_refresh_token(user_id: str, org_id: str, role: str) -> str:
    return _token(user_id, org_id, role, "refresh", timedelta(days=settings.jwt_refresh_days))
def decode_token(token: str, kind: str) -> dict:
    claims = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    if claims.get("type") != kind:
        raise jwt.InvalidTokenError(f"not a {kind} token")
    return claims

def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()

def new_api_key() -> tuple[str, str, str]:
    """(plaintext, prefix, sha256_hash). Plaintext: fp_<prefix>_<secret>, shown once."""
    prefix = secrets.token_hex(4)
    plain = f"fp_{prefix}_{secrets.token_urlsafe(32)}"
    return plain, prefix, sha256_hex(plain)

def parse_api_key_prefix(plain: str) -> str | None:
    parts = plain.split("_", 2)
    if len(parts) != 3 or parts[0] != "fp" or not parts[1]:
        return None
    return parts[1]

_signing_key: Ed25519PrivateKey | None = None
def signing_key() -> Ed25519PrivateKey:
    global _signing_key
    if _signing_key is None:
        raw = settings.bundle_signing_private_key.strip()
        if raw:
            seed = base64.b64decode(raw)
            if len(seed) != 32:
                raise ValueError("BUNDLE_SIGNING_PRIVATE_KEY must be base64 of a raw 32-byte Ed25519 seed")
            _signing_key = Ed25519PrivateKey.from_private_bytes(seed)
        else:
            log.warning("BUNDLE_SIGNING_PRIVATE_KEY unset — using ephemeral Ed25519 key for this process. "
                        "Bundles store their public key so verification still works after restart.")
            _signing_key = Ed25519PrivateKey.generate()
    return _signing_key

def sign_bytes(data: bytes) -> tuple[str, str]:
    """Returns (signature_b64, public_key_b64_raw)."""
    key = signing_key()
    pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return base64.b64encode(key.sign(data)).decode(), base64.b64encode(pub).decode()

def verify_signature(data: bytes, signature_b64: str, public_key_b64: str) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key_b64)).verify(
            base64.b64decode(signature_b64), data)
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False
