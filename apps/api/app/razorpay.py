"""Razorpay (India: UPI/cards/netbanking/wallets) — orders + signature checks.

Secret stays server-side; only key_id is exposed to the browser for checkout.js.
HTTP goes through httpx so tests can mock transport.
"""
from __future__ import annotations
import hashlib, hmac
import httpx
from app.config import settings

API_BASE = "https://api.razorpay.com/v1"

async def create_order(amount_paise: int, receipt: str, notes: dict) -> dict:
    async with httpx.AsyncClient(timeout=20) as client:
        resp = await client.post(f"{API_BASE}/orders",
            auth=(settings.razorpay_key_id, settings.razorpay_key_secret),
            json={"amount": amount_paise, "currency": "INR", "receipt": receipt,
                  "notes": notes, "payment_capture": 1})
        resp.raise_for_status()
        return resp.json()

def verify_payment_signature(order_id: str, payment_id: str, signature: str) -> bool:
    expected = hmac.new(settings.razorpay_key_secret.encode(),
                        f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
    return bool(signature) and hmac.compare_digest(expected, signature)

def verify_webhook_signature(raw: bytes, signature: str) -> bool:
    if not settings.razorpay_webhook_secret:
        return False
    expected = hmac.new(settings.razorpay_webhook_secret.encode(), raw, hashlib.sha256).hexdigest()
    return bool(signature) and hmac.compare_digest(expected, signature)
