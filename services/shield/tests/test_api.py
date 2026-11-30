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
