"""Pruebas de la API HTTP de Shield."""

from fastapi.testclient import TestClient


def test_requires_service_token(client: TestClient):
    anon = TestClient(client.app)
    assert anon.get("/health").status_code == 200
    assert anon.get("/v1/jwks").json()["keys"][0]["alg"] == "EdDSA"
    assert anon.post("/v1/passwords/hash", json={"password": "x" * 12}).status_code == 401
    bad = TestClient(client.app, headers={"X-Service-Token": "nope"})
    assert bad.post("/v1/passwords/hash", json={"password": "x" * 12}).status_code == 401


def test_full_tool_call_flow(client: TestClient):
    ws = "ws-1"
    ct = client.post("/v1/secrets/encrypt", json={"workspace_id": ws, "name": "API_TOKEN", "plaintext": "s3cr3t"}).json()["ciphertext"]

    # sin reglas, una herramienta de escritura pide aprobación
    r = client.post("/v1/permits/request", json={
        "workspace_id": ws, "actor": "u1", "server_id": "srv", "tool": "enviar", "risk": "write", "args": {"to": "x"},
        "secret_names": ["API_TOKEN"],
    }).json()
    assert r["decision"] == "ask" and "permit" not in r

    # con aprobación humana, se emite el permiso
    r = client.post("/v1/permits/request", json={
        "workspace_id": ws, "actor": "u1", "server_id": "srv", "tool": "enviar", "risk": "write", "args": {"to": "x"},
        "secret_names": ["API_TOKEN"], "approved_by": "jaime",
    }).json()
    assert r["decision"] == "allow"
    permit = r["permit"]

    # canjear con un secreto no incluido falla
    other = client.post("/v1/secrets/encrypt", json={"workspace_id": ws, "name": "OTRO", "plaintext": "y"}).json()["ciphertext"]
    bad = client.post("/v1/permits/redeem", json={"permit": permit, "server_id": "srv", "tool": "enviar", "args": {"to": "x"},
                                                  "secrets": [{"name": "OTRO", "ciphertext": other}]})
    assert bad.status_code == 403

    # el intento fallido consume el permiso (falla cerrado): hay que pedir uno nuevo
    retry = client.post("/v1/permits/redeem", json={"permit": permit, "server_id": "srv", "tool": "enviar", "args": {"to": "x"},
                                                    "secrets": [{"name": "API_TOKEN", "ciphertext": ct}]})
    assert retry.status_code == 403
    r = client.post("/v1/permits/request", json={
        "workspace_id": ws, "actor": "u1", "server_id": "srv", "tool": "enviar", "risk": "write", "args": {"to": "x"},
        "secret_names": ["API_TOKEN"], "approved_by": "jaime",
    }).json()
    ok = client.post("/v1/permits/redeem", json={"permit": r["permit"], "server_id": "srv", "tool": "enviar", "args": {"to": "x"},
                                                 "secrets": [{"name": "API_TOKEN", "ciphertext": ct}]})
    assert ok.status_code == 200 and ok.json()["secrets"] == {"API_TOKEN": "s3cr3t"}

    again = client.post("/v1/permits/redeem", json={"permit": r["permit"], "server_id": "srv", "tool": "enviar", "args": {"to": "x"}})
    assert again.status_code == 403

    events = client.get("/v1/audit", params={"workspace_id": ws}).json()["events"]
    actions = [e["action"] for e in events]
    assert "permit.ask" in actions and "permit.issued" in actions and "permit.redeemed" in actions
    assert all("s3cr3t" not in str(e) for e in events)
    assert client.get("/v1/audit/verify").json()["ok"] is True


def test_policies_roundtrip_and_deny(client: TestClient):
    ws = "ws-2"
    put = client.put(f"/v1/workspaces/{ws}/policies", json={"rules": [{"tool": "borrar", "decision": "deny"}]})
    assert put.status_code == 200
    r = client.post("/v1/permits/request", json={"workspace_id": ws, "actor": "u", "server_id": "s", "tool": "borrar",
                                                 "risk": "read", "approved_by": "alguien"}).json()
    assert r["decision"] == "deny"  # una aprobación no salta un deny
    assert client.put(f"/v1/workspaces/{ws}/policies", json={"rules": [{"decision": "quizas"}]}).status_code == 400


def test_sessions_and_passwords(client: TestClient):
    h = client.post("/v1/passwords/hash", json={"password": "contraseña-segura-1"}).json()["hash"]
    assert client.post("/v1/passwords/verify", json={"password": "contraseña-segura-1", "hash": h}).json()["valid"]
    assert client.post("/v1/passwords/hash", json={"password": "corta"}).status_code == 400
    tok = client.post("/v1/sessions/issue", json={"sub": "u1", "workspace_id": "ws", "role": "admin", "email": "a@b.es"}).json()["token"]
    v = client.post("/v1/sessions/verify", json={"token": tok}).json()
    assert v["valid"] and v["claims"]["role"] == "admin"


def test_quiet_reads_are_not_audited_but_writes_are(client: TestClient):
    ws = "ws-q"
    base = {"workspace_id": ws, "actor": "system:sync", "server_id": "inst", "args": {}, "quiet": True}
    r = client.post("/v1/permits/request", json={**base, "tool": "n8n:sync", "risk": "read"}).json()
    assert r["decision"] == "allow"
    client.post("/v1/permits/redeem", json={"permit": r["permit"], "server_id": "inst", "tool": "n8n:sync", "args": {}})
    assert client.get("/v1/audit", params={"workspace_id": ws}).json()["events"] == []
    # "quiet" no vale para escrituras: se anotan siempre
    client.post("/v1/permits/request", json={**base, "tool": "n8n:deactivate", "risk": "write"})
    actions = [e["action"] for e in client.get("/v1/audit", params={"workspace_id": ws}).json()["events"]]
    assert actions == ["permit.ask"]


def test_totp_enroll_verify_and_replay(client: TestClient):
    import time

    from shield.totp import code_at

    r = client.post("/v1/totp/enroll", json={"user_id": "u1", "account": "jaime@nodaria"}).json()
    assert r["uri"].startswith("otpauth://totp/") and r["ciphertext"].startswith("v1.")
    code = code_at(r["secret"], int(time.time() // 30))
    ok = client.post("/v1/totp/verify", json={"user_id": "u1", "ciphertext": r["ciphertext"], "code": code}).json()
    assert ok["valid"] is True
    # el mismo código no vale dos veces
    again = client.post("/v1/totp/verify", json={"user_id": "u1", "ciphertext": r["ciphertext"], "code": code}).json()
    assert again["valid"] is False
    # el texto cifrado de un usuario no sirve para otro
    other = client.post("/v1/totp/verify", json={"user_id": "u2", "ciphertext": r["ciphertext"], "code": code}).json()
    assert other["valid"] is False
    bad = client.post("/v1/totp/verify", json={"user_id": "u1", "ciphertext": r["ciphertext"], "code": "000000"}).json()
    assert bad["valid"] is False


def test_rotate_master_key(settings, client: TestClient):
    import os

    from shield.main import create_app
    from shield.rotate_kek import rotate
    from shield.store import Store

    ct = client.post("/v1/secrets/encrypt", json={"workspace_id": "ws-r", "name": "K", "plaintext": "hola"}).json()["ciphertext"]
    new_key = os.urandom(32)
    assert rotate(Store(settings.data_dir / "shield.db"), settings.master_key, new_key) >= 1
    rotated = TestClient(create_app(settings.__class__(**{**settings.__dict__, "master_key": new_key})),
                         headers={"X-Service-Token": "t" * 40})
    # el secreto antiguo se sigue pudiendo usar con la clave nueva
    r = rotated.post("/v1/permits/request", json={"workspace_id": "ws-r", "actor": "u", "server_id": "s", "tool": "t",
                                                  "risk": "read", "secret_names": ["K"]}).json()
    out = rotated.post("/v1/permits/redeem", json={"permit": r["permit"], "server_id": "s", "tool": "t",
                                                   "secrets": [{"name": "K", "ciphertext": ct}]}).json()
    assert out["secrets"]["K"] == "hola"
