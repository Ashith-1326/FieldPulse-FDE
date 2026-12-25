"""Argon2id passwords (legacy PBKDF2 verify+rehash), JWT access, fp_ API keys, Ed25519 bundles."""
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
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
_hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)
COMMON_PASSWORDS = {
    "password", "password1", "password123", "12345678", "123456789", "1234567890",
    "qwerty123", "letmein123", "admin123", "welcome123", "iloveyou", "football",
    "monkey123", "dragon123", "sunshine", "princess", "baseball", "superman",
    "trustno1", "fieldpulse", "fieldpulse123", "india123", "mumbai123", "delhi123",
    "changeme", "secret123", "abc12345", "passw0rd", "p@ssw0rd", "demo1234",
}

def hash_password(password: str) -> str:
    return _hasher.hash(password)

_dummy_hash: str | None = None
def verify_dummy(password: str) -> None:
    """Burn one Argon2 verify so unknown-email logins match known-email timing."""
    global _dummy_hash
    if _dummy_hash is None:
        _dummy_hash = _hasher.hash("dummy-password-for-timing")
    verify_password(password, _dummy_hash)

def verify_password(password: str, stored: str) -> bool:
    if stored.startswith("$argon2"):
        try:
            return _hasher.verify(stored, password)
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    try:  # legacy PBKDF2 rows, rehashed to Argon2id on next successful login
        scheme, iterations, salt_b64, digest_b64 = stored.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), base64.b64decode(salt_b64), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)

def password_needs_rehash(stored: str) -> bool:
    if not stored.startswith("$argon2"):
        return True
    try:
        return _hasher.check_needs_rehash(stored)
    except InvalidHashError:
        return True

def password_policy_error(password: str, email: str = "") -> str | None:
    if len(password) < 10:
        return "Password must be at least 10 characters"
    if password.lower() in COMMON_PASSWORDS:
        return "Password is too common; choose a less predictable one"
    local = email.split("@")[0].lower()
    if local and len(local) >= 4 and local in password.lower():
        return "Password must not contain your email name"
    return None

async def hibp_breached(password: str) -> bool:
    """Optional k-anonymity breach check (HIBP_CHECK=1). Only a 5-char SHA-1
    prefix leaves the server; the password itself never does. Off by default."""
    if not settings.hibp_check:
        return False
    import httpx
    digest = hashlib.sha1(password.encode()).hexdigest().upper()
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            resp = await client.get(f"https://api.pwnedpasswords.com/range/{digest[:5]}")
        if resp.status_code != 200:
            return False
        suffixes = {line.split(":")[0] for line in resp.text.splitlines()}
        return digest[5:] in suffixes
    except Exception:
        return False  # fail open on network error; denylist still applies

def _token(user_id: str, org_id: str, role: str, kind: str, ttl: timedelta, sid: str = "") -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({"sub": user_id, "org_id": org_id, "role": role, "iat": now,
                       "exp": now + ttl, "type": kind, "jti": secrets.token_hex(8), "sid": sid},
                      settings.jwt_secret, algorithm="HS256")

def create_access_token(user_id: str, org_id: str, role: str, sid: str = "") -> str:
    return _token(user_id, org_id, role, "access", timedelta(minutes=settings.jwt_access_minutes), sid)
def create_mfa_token(user_id: str, org_id: str) -> str:
    return _token(user_id, org_id, "", "mfa", timedelta(minutes=5))
def decode_token(token: str, kind: str) -> dict:
    claims = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"],
                        options={"require": ["exp", "iat", "sub"]})
    if claims.get("type") != kind:
        raise jwt.InvalidTokenError(f"not a {kind} token")
    return claims

def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()

def new_api_key() -> tuple[str, str, str]:
    """(plaintext, prefix, sha256_hash). Plaintext: fp_<prefix>_<secret>, shown once."""
    prefix = secrets.token_hex(6)  # 48-bit; lookup also tolerates legacy collisions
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
