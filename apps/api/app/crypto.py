"""AES-256-GCM envelope encryption for connector credentials and TOTP secrets.

Format: v1:<base64 nonce>:<base64 ciphertext>. Key from
CONNECTOR_ENCRYPTION_KEY (base64 of 32 random bytes). Rotation: decrypt with
old key offline, re-encrypt with new key, bump prefix to v2 (see SECURITY.md).
Dev fallback derives a key from JWT_SECRET so local/demo runs work; production
must set a dedicated key (startup warning is logged otherwise).
"""
from __future__ import annotations
import base64, hashlib, logging, secrets
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from app.config import settings
log = logging.getLogger("fieldpulse.crypto")
_warned = False

def _key() -> bytes:
    global _warned
    raw = settings.connector_encryption_key.strip()
    if raw:
        key = base64.b64decode(raw)
        if len(key) != 32:
            raise ValueError("CONNECTOR_ENCRYPTION_KEY must be base64 of 32 bytes")
        return key
    if not _warned:
        log.warning("CONNECTOR_ENCRYPTION_KEY unset — deriving dev key from JWT_SECRET. "
                    "Set a dedicated base64 32-byte key in production.")
        _warned = True
    return hashlib.sha256(("fieldpulse-connector:" + settings.jwt_secret).encode()).digest()

def encrypt_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    nonce = secrets.token_bytes(12)
    ct = AESGCM(_key()).encrypt(nonce, plaintext.encode(), b"fieldpulse:v1")
    return "v1:{}:{}".format(base64.b64encode(nonce).decode(), base64.b64encode(ct).decode())

def decrypt_secret(stored: str) -> str:
    if not stored:
        return ""
    if not stored.startswith("v1:"):
        return stored  # legacy plaintext row; re-encrypted on next write
    try:
        _, nonce_b64, ct_b64 = stored.split(":", 2)
        return AESGCM(_key()).decrypt(base64.b64decode(nonce_b64), base64.b64decode(ct_b64),
                                       b"fieldpulse:v1").decode()
    except Exception:
        # Corrupt/rotated-key ciphertext must fail auth, not 500.
        log.warning("decrypt_secret failed (corrupt value or wrong key)")
        return ""

def is_encrypted(stored: str) -> bool:
    return stored.startswith("v1:")
