"""Pruebas de las piezas criptográficas y de políticas, sin HTTP."""

import os
import time

import pytest

from shield.audit import AuditLog
from shield.passwords import WeakPasswordError, hash_password, verify_password
from shield.policy import PolicyRequest, evaluate, validate_rules
from shield.signing import Signer
from shield.store import Store
from shield.tokens import TokenError, TokenService
from shield.vault import Vault, VaultError


@pytest.fixture()
def store(tmp_path):
    return Store(tmp_path / "s.db")


@pytest.fixture()
def signer(tmp_path):
    return Signer.load_or_create(tmp_path / "k.pem")


# ---------- vault ----------
def test_vault_roundtrip_and_binding(store):
    v = Vault(store, os.urandom(32))
    ct = v.encrypt("ws1", "OPENAI_KEY", "sk-123")
    assert "sk-123" not in ct
    assert v.decrypt("ws1", "OPENAI_KEY", ct) == "sk-123"
    with pytest.raises(VaultError):
        v.decrypt("ws2", "OPENAI_KEY", ct)  # otro workspace
    with pytest.raises(VaultError):
        v.decrypt("ws1", "OTRO_NOMBRE", ct)  # renombrado


def test_vault_detects_tampering(store):
    v = Vault(store, os.urandom(32))
    ct = v.encrypt("ws1", "K", "valor")
    parts = ct.split(".")
    parts[3] = parts[3][:-2] + ("AA" if parts[3][-2:] != "AA" else "BB")
    with pytest.raises(VaultError):
        v.decrypt("ws1", "K", ".".join(parts))


def test_vault_rotation_keeps_old_secrets_readable(store):
    v = Vault(store, os.urandom(32))
    old = v.encrypt("ws1", "K", "uno")
    v.rotate("ws1")
    new = v.reencrypt("ws1", "K", old)
    assert old.split(".")[1] != new.split(".")[1]
    assert v.decrypt("ws1", "K", old) == "uno"
    assert v.decrypt("ws1", "K", new) == "uno"


def test_vault_wrong_master_key_fails(store):
    Vault(store, os.urandom(32)).encrypt("ws1", "K", "x")
    other = Vault(store, os.urandom(32))
    ct_row = store.execute("SELECT key_id FROM data_keys").fetchone()
    with pytest.raises(VaultError):
        other.decrypt("ws1", "K", f"v1.{ct_row['key_id']}.AAAAAAAAAAAAAAAA.AAAA")


# ---------- contraseñas ----------
def test_passwords():
    h = hash_password("una-contraseña-larga")
    assert h.startswith("$argon2id$")
    assert verify_password("una-contraseña-larga", h) == (True, False)
    assert verify_password("otra", h)[0] is False
    with pytest.raises(WeakPasswordError):
        hash_password("corta")


# ---------- tokens y permisos ----------
def test_session_token(store, signer):
    ts = TokenService(signer, store, "iss", 900, 60)
    tok, _ = ts.issue_session("u1", "ws1", "owner", "a@b.es")
    claims = ts.verify_session(tok)
    assert claims["sub"] == "u1" and claims["ws"] == "ws1" and claims["role"] == "owner"
    with pytest.raises(TokenError):
        ts.verify_session(tok[:-3] + "abc")


def test_permit_is_single_use_and_bound_to_args(store, signer):
    ts = TokenService(signer, store, "iss", 900, 60)
    permit, _ = ts.issue_permit(workspace_id="ws1", actor="u1", run_id="r", step_id="s", server_id="srv",
                                tool="sumar", args={"a": 1, "b": 2}, secret_names=[], decision_reason="test")
    with pytest.raises(TokenError, match="argumentos"):
        ts.redeem_permit(permit, server_id="srv", tool="sumar", args={"a": 1, "b": 3})
    with pytest.raises(TokenError, match="servidor o herramienta"):
        ts.redeem_permit(permit, server_id="srv", tool="borrar", args={"a": 1, "b": 2})
    assert ts.redeem_permit(permit, server_id="srv", tool="sumar", args={"b": 2, "a": 1})["tool"] == "sumar"
    with pytest.raises(TokenError, match="ya se ha usado"):
        ts.redeem_permit(permit, server_id="srv", tool="sumar", args={"a": 1, "b": 2})


def test_permit_expires(store, signer):
    ts = TokenService(signer, store, "iss", 900, -1)
    permit, _ = ts.issue_permit(workspace_id="ws1", actor="u1", run_id=None, step_id=None, server_id="srv",
                                tool="t", args={}, secret_names=[], decision_reason="test")
    time.sleep(0.01)
    with pytest.raises(TokenError):
        ts.redeem_permit(permit, server_id="srv", tool="t", args={})


# ---------- políticas ----------
def test_policy_defaults_by_risk():
    assert evaluate([], PolicyRequest("s", "t", "read")).decision == "allow"
    assert evaluate([], PolicyRequest("s", "t", "write")).decision == "ask"
    assert evaluate([], PolicyRequest("s", "t", "unknown")).decision == "ask"


def test_policy_specificity_and_strictness():
    rules = validate_rules([
        {"scope": "workspace", "tool": "*", "decision": "allow"},
        {"scope": "workspace", "server_id": "s", "tool": "borrar", "decision": "deny"},
        {"scope": "agent", "scope_id": "a1", "tool": "enviar", "decision": "allow"},
        {"scope": "agent", "scope_id": "a1", "tool": "enviar", "decision": "ask"},
    ])
    assert evaluate(rules, PolicyRequest("s", "leer", "write")).decision == "allow"
    assert evaluate(rules, PolicyRequest("s", "borrar", "write")).decision == "deny"
    # misma especificidad: gana la más restrictiva
    assert evaluate(rules, PolicyRequest("s", "enviar", "write", agent_id="a1")).decision == "ask"


def test_destructive_never_allowed_without_approval():
    rules = validate_rules([{"scope": "workspace", "tool": "drop_db", "decision": "allow"}])
    assert evaluate(rules, PolicyRequest("s", "drop_db", "destructive")).decision == "ask"


def test_validate_rules_rejects_bad_input():
    with pytest.raises(ValueError):
        validate_rules([{"decision": "maybe"}])
    with pytest.raises(ValueError):
        validate_rules([{"scope": "agent", "decision": "allow"}])


# ---------- auditoría ----------
def test_audit_chain_detects_tampering(store, signer):
    log = AuditLog(store, signer)
    for i in range(5):
        log.append("ws1", "u1", "test.event", f"obj:{i}", {"i": i})
    assert log.verify() == {"ok": True, "count": 5, "broken_at": None}
    store.execute("UPDATE audit_events SET data_json='{\"i\": 99}' WHERE seq=3")
    res = log.verify()
    assert res["ok"] is False and res["broken_at"] == 3


def test_audit_detects_deletion(store, signer):
    log = AuditLog(store, signer)
    for i in range(4):
        log.append("ws1", "u1", "test.event", f"obj:{i}")
    store.execute("DELETE FROM audit_events WHERE seq=2")
    assert log.verify()["broken_at"] == 3
