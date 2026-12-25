"""RFC 6238 TOTP (stdlib only) + recovery codes."""
from __future__ import annotations
import base64, hashlib, hmac, secrets, struct, time
from urllib.parse import quote

def new_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")

def _code(secret_b32: str, counter: int) -> str:
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8))
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return f"{value % 1_000_000:06d}"

def verify_totp(secret_b32: str, code: str, window: int = 1) -> bool:
    code = (code or "").strip().replace(" ", "")
    if len(code) != 6 or not code.isdigit() or not secret_b32:
        return False
    counter = int(time.time()) // 30
    return any(hmac.compare_digest(_code(secret_b32, counter + d), code)
               for d in range(-window, window + 1))

def provisioning_uri(secret_b32: str, email: str) -> str:
    label = quote(f"FieldPulse FDE:{email}")
    return f"otpauth://totp/{label}?secret={secret_b32}&issuer=FieldPulse%20FDE&digits=6&period=30"

def new_recovery_codes(n: int = 8) -> list[str]:
    return [f"{secrets.token_hex(2)}-{secrets.token_hex(2)}-{secrets.token_hex(2)}" for _ in range(n)]

def hash_recovery_code(code: str) -> str:
    return hashlib.sha256(code.strip().lower().encode()).hexdigest()
