from conftest import BASE, as_list, auth, make_environment, register, uniq


async def _api_key(client, token, scopes=("ingest",)):
    resp = await client.post(
        f"{BASE}/api-keys",
        json={"name": uniq("key"), "scopes": list(scopes)},
        headers=auth(token),
    )
    assert resp.status_code in (200, 201), resp.text
    data = resp.json()
    assert data.get("key"), data
    return data["key"]


async def test_ingest_telemetry_idempotency(client):
    owner = await register(client)
    token = owner["access_token"]
    env = await make_environment(client, token)
    key = await _api_key(client, token)

    event_id = uniq("evt")
    payload = {
        "event_id": event_id,
        "environment_id": env["id"],
        "kind": "heartbeat",
        "latency_ms": 42,
        "error": False,
        "message": "ok",
        "version": "1.0.0",
    }
    first = await client.post(
        f"{BASE}/ingest/telemetry", json=payload, headers={"X-API-Key": key}
    )
    assert first.status_code in (200, 201, 202), first.text
    assert first.json().get("accepted") is True, first.text
    assert first.json().get("duplicate") in (False, None), first.text

    second = await client.post(
        f"{BASE}/ingest/telemetry", json=payload, headers={"X-API-Key": key}
    )
    assert second.status_code in (200, 201, 202), second.text
    assert second.json().get("duplicate") is True, second.text

    # Exactly one stored event for that idempotency key.
    events = await client.get(
        f"{BASE}/telemetry?environment_id={env['id']}&limit=100", headers=auth(token)
    )
    assert events.status_code == 200, events.text
    assert [e for e in as_list(events.json()) if e.get("event_id") == event_id].__len__() == 1

    # No key / bad key is rejected.
    anon = await client.post(f"{BASE}/ingest/telemetry", json=payload)
    assert anon.status_code in (401, 403), anon.text


async def test_incident_webhook_idempotency(client):
    owner = await register(client)
    token = owner["access_token"]
    env = await make_environment(client, token)
    key = await _api_key(client, token)

    title = uniq("disk-full")
    payload = {
        "event_id": uniq("wh"),
        "source": "alertmanager",
        "severity": "sev2",
        "title": title,
        "environment_id": env["id"],
        "detail": "disk at 95%",
    }
    first = await client.post(
        f"{BASE}/ingest/webhook", json=payload, headers={"X-API-Key": key}
    )
    assert first.status_code in (200, 201, 202), first.text

    second = await client.post(
        f"{BASE}/ingest/webhook", json=payload, headers={"X-API-Key": key}
    )
    assert second.status_code in (200, 201, 202), second.text
    body = second.json()
    assert body.get("duplicate") is True or body.get("accepted") is False or body.get("incident_created") is False, body

    incidents = await client.get(f"{BASE}/incidents", headers=auth(token))
    assert incidents.status_code == 200, incidents.text
    matching = [i for i in as_list(incidents.json()) if i.get("title") == title]
    assert len(matching) == 1, matching


async def test_stripe_webhook_idempotency_unsigned(client):
    # Unsigned webhook (no secret configured) must fail closed, never activate.
    import hashlib, hmac, json, time
    from app.config import settings
    event = {
        "id": uniq("evt_stripe"),
        "type": "checkout.session.completed",
        "data": {"object": {"id": uniq("cs_test"), "metadata": {}}},
    }
    unsigned = await client.post(f"{BASE}/billing/webhook", json=event)
    assert unsigned.status_code == 503, unsigned.text
    # Signed webhook dedupes by event id.
    object.__setattr__(settings, "stripe_webhook_secret", "whsec_test_secret")
    try:
        raw = json.dumps(event).encode()
        ts = int(time.time())
        sig = hmac.new(b"whsec_test_secret", f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
        headers = {"Content-Type": "application/json",
                   "Stripe-Signature": f"t={ts},v1={sig}"}
        first = await client.post(f"{BASE}/billing/webhook", content=raw, headers=headers)
        assert first.status_code == 200, first.text
        assert first.json().get("received") is True, first.text
        assert first.json().get("duplicate") in (False, None), first.text
        second = await client.post(f"{BASE}/billing/webhook", content=raw, headers=headers)
        assert second.status_code == 200, second.text
        assert second.json().get("duplicate") is True, second.text
        # Stale timestamp replay rejected by Stripe tolerance window.
        stale = ts - 3600
        sig2 = hmac.new(b"whsec_test_secret", f"{stale}.".encode() + raw, hashlib.sha256).hexdigest()
        replay = await client.post(f"{BASE}/billing/webhook", content=raw, headers={
            "Content-Type": "application/json", "Stripe-Signature": f"t={stale},v1={sig2}"})
        assert replay.status_code == 400, replay.text
    finally:
        object.__setattr__(settings, "stripe_webhook_secret", "")


async def test_billing_not_configured_503(client):
    owner = await register(client)
    token = owner["access_token"]

    billing = await client.get(f"{BASE}/billing", headers=auth(token))
    assert billing.status_code == 200, billing.text
    assert billing.json().get("billing_configured") is False, billing.text
    assert billing.json().get("plans"), billing.text

    checkout = await client.post(
        f"{BASE}/billing/checkout",
        json={"plan": "growth", "confirm": True},
        headers=auth(token),
    )
    assert checkout.status_code == 503, checkout.text
    assert checkout.json().get("code") == "billing_not_configured"

    portal = await client.post(
        f"{BASE}/billing/portal", json={"confirm": True}, headers=auth(token)
    )
    assert portal.status_code == 503, portal.text


async def test_plan_gating_environment_limit_402(client):
    # Fresh orgs start on starter; create environments until the quota bites.
    owner = await register(client)
    token = owner["access_token"]

    created = 0
    limited = None
    for _ in range(30):
        resp = await client.post(
            f"{BASE}/environments",
            json={
                "name": uniq("quota-env"),
                "client_name": "Acme",
                "kind": "staging",
                "connector_type": "https",
                "connector_endpoint": "https://client.example.com/hook",
                "sla_target_pct": 99.0,
                "current_version": "1.0.0",
            },
            headers=auth(token),
        )
        if resp.status_code == 402:
            limited = resp
            break
        assert resp.status_code in (200, 201), resp.text
        created += 1

    assert limited is not None, f"starter plan never gated after {created} environments"
    assert created >= 1
    assert limited.json().get("code") == "plan_limit", limited.text
