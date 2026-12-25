"""India billing: INR plans, GST math, Razorpay order/verify/webhook."""
import hashlib, hmac, json
import pytest
from conftest import BASE, auth, register, uniq

@pytest.fixture(autouse=True)
def _reset_razorpay():
    yield
    from app.config import settings
    for k in ("razorpay_key_id", "razorpay_key_secret", "razorpay_webhook_secret"):
        object.__setattr__(settings, k, "")

def _set_razorpay(monkeypatch, key_id="rzp_test_key", secret="test_secret", webhook="wh_secret"):
    from app.config import settings
    for k, v in [("razorpay_key_id", key_id), ("razorpay_key_secret", secret),
                 ("razorpay_webhook_secret", webhook), ("seller_state_code", "KA")]:
        object.__setattr__(settings, k, v)

async def test_inr_plans_and_gst_invoice_seed_shape(client):
    owner = await register(client)
    r = await client.get(f"{BASE}/billing", headers=auth(owner["access_token"]))
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["currency"] == "INR" and b["provider"] == "razorpay"
    prices = {p["key"]: p for p in b["plans"]}
    assert prices["starter"]["price_inr_month"] == 4999 and prices["starter"]["price_paise"] == 499900
    assert prices["growth"]["price_inr_month"] == 19999
    assert prices["enterprise"]["price_inr_month"] == 79999
    assert all(p["currency"] == "INR" and p["gst_rate_pct"] == 18 for p in b["plans"])

def test_gst_breakdown_math():
    from app.helpers import gst_breakdown
    intra = gst_breakdown(499900, "KA", "KA")
    assert intra["gst_paise"] == 89982 and intra["cgst_paise"] + intra["sgst_paise"] == 89982
    assert intra["igst_paise"] == 0 and intra["total_paise"] == 589882
    inter = gst_breakdown(1999900, "MH", "KA")
    assert inter["igst_paise"] == 359982 and inter["cgst_paise"] == 0
    assert inter["total_paise"] == 2359882

async def test_razorpay_unconfigured_503(client, monkeypatch):
    _set_razorpay(monkeypatch, key_id="", secret="")
    owner = await register(client)
    r = await client.post(f"{BASE}/billing/razorpay/order",
                          json={"plan": "growth", "confirm": True}, headers=auth(owner["access_token"]))
    assert r.status_code == 503 and r.json().get("code") == "billing_not_configured", r.text

async def test_razorpay_order_mocked_and_verify(client, monkeypatch):
    _set_razorpay(monkeypatch)
    from app.routers import admin
    captured = {}
    async def fake_create(amount_paise, receipt, notes):
        captured.update(amount=amount_paise, receipt=receipt, notes=notes)
        return {"id": "order_test123", "amount": amount_paise, "currency": "INR"}
    monkeypatch.setattr(admin.rzp, "create_order", fake_create)
    async def fake_fetch_order(order_id):
        return {"id": order_id, "amount": 589882, "status": "paid",
                "notes": {"org_id": captured["notes"]["org_id"], "plan": "starter"}}
    async def fake_fetch_payment(payment_id):
        return {"id": payment_id, "order_id": "order_test123", "amount": 589882,
                "status": "captured"}
    monkeypatch.setattr(admin.rzp, "fetch_order", fake_fetch_order)
    monkeypatch.setattr(admin.rzp, "fetch_payment", fake_fetch_payment)
    owner = await register(client)
    tok = auth(owner["access_token"])
    # GST profile: intra-state KA -> CGST+SGST; bad GSTIN/phone rejected
    bad = await client.put(f"{BASE}/billing/profile", json={"gstin": "BAD", "phone": "123"}, headers=tok)
    assert bad.status_code == 422, bad.text
    ok = await client.put(f"{BASE}/billing/profile",
                          json={"gstin": "29ABCDE1234F1Z5", "billing_state_code": "KA", "phone": "+919876543210"},
                          headers=tok)
    assert ok.status_code == 200, ok.text
    r = await client.post(f"{BASE}/billing/razorpay/order",
                          json={"plan": "starter", "confirm": True}, headers=tok)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["amount_paise"] == 589882 and body["currency"] == "INR"
    assert captured["amount"] == 589882 and captured["notes"]["plan"] == "starter"
    assert body["gst"]["cgst_paise"] > 0 and body["gst"]["igst_paise"] == 0
    # invalid signature rejected
    bad_sig = await client.post(f"{BASE}/billing/razorpay/verify", headers=tok, json={
        "plan": "starter", "razorpay_order_id": "order_test123",
        "razorpay_payment_id": "pay_test123", "razorpay_signature": "deadbeef"})
    assert bad_sig.status_code == 400, bad_sig.text
    sig = hmac.new(b"test_secret", b"order_test123|pay_test123", hashlib.sha256).hexdigest()
    good = await client.post(f"{BASE}/billing/razorpay/verify", headers=tok, json={
        "plan": "starter", "razorpay_order_id": "order_test123",
        "razorpay_payment_id": "pay_test123", "razorpay_signature": sig})
    assert good.status_code == 200, good.text
    inv = good.json()["invoice"]
    assert inv["amount_paise"] == 589882 and inv["gstin"] == "29ABCDE1234F1Z5"
    assert inv["cgst_paise"] + inv["sgst_paise"] == inv["gst_paise"] == 89982
    # verify again -> same invoice (idempotent by payment id)
    again = await client.post(f"{BASE}/billing/razorpay/verify", headers=tok, json={
        "plan": "starter", "razorpay_order_id": "order_test123",
        "razorpay_payment_id": "pay_test123", "razorpay_signature": sig})
    assert again.json()["invoice"]["id"] == inv["id"]

async def test_razorpay_webhook_signature_and_idempotency(client, monkeypatch):
    _set_razorpay(monkeypatch)
    owner = await register(client)
    me = await client.get(f"{BASE}/auth/me", headers=auth(owner["access_token"]))
    org_id = me.json()["org"]["id"]
    pay_id = uniq("pay")
    event = {"event": "payment.captured", "payload": {
        "payment": {"entity": {"id": pay_id, "order_id": "order_wh1", "amount": 2359882,
                               "currency": "INR", "notes": {"org_id": org_id, "plan": "growth"}}},
        "order": {"entity": {"id": "order_wh1", "amount": 2359882,
                             "notes": {"org_id": org_id, "plan": "growth"}}}}}
    raw = json.dumps(event).encode()
    bad = await client.post(f"{BASE}/billing/razorpay/webhook", content=raw,
                            headers={"Content-Type": "application/json", "X-Razorpay-Signature": "bad"})
    assert bad.status_code == 400, bad.text
    sig = hmac.new(b"wh_secret", raw, hashlib.sha256).hexdigest()
    headers = {"Content-Type": "application/json", "X-Razorpay-Signature": sig,
               "X-Razorpay-Event-Id": uniq("evt")}
    first = await client.post(f"{BASE}/billing/razorpay/webhook", content=raw, headers=headers)
    assert first.status_code == 200 and first.json()["duplicate"] is False, first.text
    second = await client.post(f"{BASE}/billing/razorpay/webhook", content=raw, headers=headers)
    assert second.json()["duplicate"] is True, second.text
    b = (await client.get(f"{BASE}/billing", headers=auth(owner["access_token"]))).json()
    assert b["plan"] == "growth"
    paid = [i for i in b["invoices"] if i["amount_paise"] == 2359882]
    assert len(paid) == 1 and paid[0]["igst_paise"] == 359982
