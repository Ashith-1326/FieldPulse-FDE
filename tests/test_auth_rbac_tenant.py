from conftest import BASE, as_list, auth, make_environment, register, uniq


async def test_healthz(client):
    resp = await client.get("/healthz")
    if resp.status_code == 404:
        resp = await client.get(f"{BASE}/healthz")
    assert resp.status_code == 200, resp.text
    assert resp.json().get("status") == "ok"


async def test_register_login_me(client):
    account = await register(client)
    assert "refresh_token" not in account  # refresh lives in HttpOnly cookie only
    assert account.get("user", {}).get("email") == account["email"]
    assert account.get("org")

    me = await client.get(f"{BASE}/auth/me", headers=auth(account["access_token"]))
    assert me.status_code == 200, me.text
    assert me.json()["user"]["email"] == account["email"]
    assert me.json().get("role") == "owner"

    login = await client.post(
        f"{BASE}/auth/login",
        json={"email": account["email"], "password": account["password"]},
    )
    assert login.status_code == 200, login.text
    assert login.json().get("access_token")

    bad = await client.post(
        f"{BASE}/auth/login",
        json={"email": account["email"], "password": "wrong-password"},
    )
    assert bad.status_code in (400, 401, 403), bad.text

    client.cookies.clear()  # cookie session from login above
    anon = await client.get(f"{BASE}/auth/me")
    assert anon.status_code in (401, 403), anon.text


async def test_viewer_is_read_only(client):
    owner = await register(client)
    viewer_email = f"{uniq('viewer')}@example.com"
    created = await client.post(
        f"{BASE}/members",
        json={"email": viewer_email, "password": "viewer-password-123", "role": "viewer"},
        headers=auth(owner["access_token"]),
    )
    assert created.status_code in (200, 201), created.text

    login = await client.post(
        f"{BASE}/auth/login",
        json={"email": viewer_email, "password": "viewer-password-123"},
    )
    assert login.status_code == 200, login.text
    viewer_token = login.json()["access_token"]

    # Reads allowed...
    read = await client.get(f"{BASE}/environments", headers=auth(viewer_token))
    assert read.status_code == 200, read.text

    # ...writes denied with 403.
    write = await client.post(
        f"{BASE}/environments",
        json={
            "name": uniq("viewer-env"),
            "client_name": "Acme",
            "kind": "staging",
            "connector_type": "https",
            "connector_endpoint": "https://client.example.com/hook",
            "sla_target_pct": 99.0,
            "current_version": "1.0.0",
        },
        headers=auth(viewer_token),
    )
    assert write.status_code == 403, write.text

    incident = await client.post(
        f"{BASE}/incidents",
        json={"severity": "sev3", "title": "viewer must not create this"},
        headers=auth(viewer_token),
    )
    assert incident.status_code == 403, incident.text


async def test_tenant_isolation(client):
    org_a = await register(client)
    org_b = await register(client)
    env_a = await make_environment(client, org_a["access_token"])

    # Org B cannot read org A's environment by id...
    leaked = await client.get(
        f"{BASE}/environments/{env_a['id']}", headers=auth(org_b["access_token"])
    )
    assert leaked.status_code in (403, 404), leaked.text

    # ...nor see it in listings, nor mutate/delete it.
    listing = await client.get(f"{BASE}/environments", headers=auth(org_b["access_token"]))
    assert listing.status_code == 200, listing.text
    assert env_a["id"] not in [e["id"] for e in as_list(listing.json())]

    patch = await client.patch(
        f"{BASE}/environments/{env_a['id']}",
        json={"desired_version": "9.9.9"},
        headers=auth(org_b["access_token"]),
    )
    assert patch.status_code in (403, 404), patch.text

    delete = await client.delete(
        f"{BASE}/environments/{env_a['id']}?confirm=true",
        headers=auth(org_b["access_token"]),
    )
    assert delete.status_code in (403, 404), delete.text

    # Still intact for its owner.
    own = await client.get(
        f"{BASE}/environments/{env_a['id']}", headers=auth(org_a["access_token"])
    )
    assert own.status_code == 200, own.text
