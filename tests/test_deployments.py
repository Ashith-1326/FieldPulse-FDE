from conftest import BASE, auth, make_environment, make_runbook, register


async def _draft(client, token, to_version="2.0.0"):
    env = await make_environment(client, token, current_version="1.0.0")
    runbook = await make_runbook(client, token)
    resp = await client.post(
        f"{BASE}/deployments",
        json={
            "environment_id": env["id"],
            "runbook_id": runbook["id"],
            "to_version": to_version,
        },
        headers=auth(token),
    )
    assert resp.status_code in (200, 201), resp.text
    return env, resp.json()


async def test_deployment_flow_dry_run_and_rollback(client):
    owner = await register(client)
    token = owner["access_token"]
    env, dep = await _draft(client, token)

    assert dep["state"] == "DRAFT"
    assert dep["from_version"] == "1.0.0"
    assert dep["to_version"] == "2.0.0"

    # Dry-run diff is computed at creation and on demand, and shows the bump.
    diff = dep.get("dry_run_diff") or []
    assert diff, f"expected non-empty dry_run_diff, got {dep}"
    assert any("2.0.0" in str(entry.get("desired", "")) for entry in diff), diff

    rerun = await client.post(
        f"{BASE}/deployments/{dep['id']}/dry-run", json={}, headers=auth(token)
    )
    assert rerun.status_code == 200, rerun.text
    assert rerun.json().get("dry_run_diff")

    # Approval checkpoint: confirm=false must not advance the state.
    unconfirmed = await client.post(
        f"{BASE}/deployments/{dep['id']}/verify",
        json={"confirm": False, "reason": "not actually approving"},
        headers=auth(token),
    )
    assert unconfirmed.status_code in (400, 403, 422), unconfirmed.text
    still = await client.get(f"{BASE}/deployments/{dep['id']}", headers=auth(token))
    assert still.json()["state"] == "DRAFT"

    # Invalid transition: DRAFT cannot jump straight to PROMOTED.
    invalid = await client.post(
        f"{BASE}/deployments/{dep['id']}/promote",
        json={"confirm": True, "reason": "skip verification"},
        headers=auth(token),
    )
    assert invalid.status_code == 409, invalid.text
    assert invalid.json().get("code") == "invalid_transition"

    # Valid flow: verify -> promote (env version moves) -> rollback (restored).
    verify = await client.post(
        f"{BASE}/deployments/{dep['id']}/verify",
        json={"confirm": True, "reason": "checks green"},
        headers=auth(token),
    )
    assert verify.status_code == 200, verify.text
    assert verify.json()["state"] == "VERIFYING"

    promote = await client.post(
        f"{BASE}/deployments/{dep['id']}/promote",
        json={"confirm": True, "reason": "ship it"},
        headers=auth(token),
    )
    assert promote.status_code == 200, promote.text
    assert promote.json()["state"] == "PROMOTED"

    promoted_env = await client.get(
        f"{BASE}/environments/{env['id']}", headers=auth(token)
    )
    assert promoted_env.json()["current_version"] == "2.0.0"

    rollback = await client.post(
        f"{BASE}/deployments/{dep['id']}/rollback",
        json={"confirm": True, "reason": "error rate spiked"},
        headers=auth(token),
    )
    assert rollback.status_code == 200, rollback.text
    assert rollback.json()["state"] == "ROLLED_BACK"

    restored_env = await client.get(
        f"{BASE}/environments/{env['id']}", headers=auth(token)
    )
    assert restored_env.json()["current_version"] == "1.0.0", restored_env.text

    # Terminal-ish: rolled back can be audited, then nothing else moves it.
    audit = await client.post(
        f"{BASE}/deployments/{dep['id']}/audit",
        json={"confirm": True, "reason": "post-incident review done"},
        headers=auth(token),
    )
    assert audit.status_code == 200, audit.text
    assert audit.json()["state"] == "AUDITED"
    assert audit.json().get("transitions"), "transition history must be recorded"

    again = await client.post(
        f"{BASE}/deployments/{dep['id']}/promote",
        json={"confirm": True, "reason": "zombie deployment"},
        headers=auth(token),
    )
    assert again.status_code == 409, again.text


async def test_bundle_sign_and_verify(client):
    owner = await register(client)
    token = owner["access_token"]
    _env, dep = await _draft(client, token)

    for action in ("verify", "promote"):
        resp = await client.post(
            f"{BASE}/deployments/{dep['id']}/{action}",
            json={"confirm": True, "reason": f"{action} for bundle test"},
            headers=auth(token),
        )
        assert resp.status_code == 200, resp.text

    bundle_resp = await client.post(
        f"{BASE}/deployments/{dep['id']}/bundle", json={}, headers=auth(token)
    )
    assert bundle_resp.status_code in (200, 201), bundle_resp.text
    bundle = bundle_resp.json()
    assert bundle.get("sha256"), bundle
    assert bundle.get("signature"), bundle
    assert bundle.get("public_key"), bundle

    fetched = await client.get(f"{BASE}/bundles/{bundle['id']}", headers=auth(token))
    assert fetched.status_code == 200, fetched.text

    verify = await client.post(
        f"{BASE}/bundles/{bundle['id']}/verify", json={}, headers=auth(token)
    )
    assert verify.status_code == 200, verify.text
    result = verify.json()
    assert result.get("valid") is True, result
    assert result.get("sha256_matches") is True, result
    assert result.get("signature_valid") is True, result
