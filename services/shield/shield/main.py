"""API HTTP de Connect Shield (FastAPI).

Solo escucha en la red interna de Docker. Todas las rutas, salvo /health y /v1/jwks,
exigen la cabecera X-Service-Token. Shield falla cerrado: si algo no cuadra, deniega.
"""

from __future__ import annotations

import hmac
import json
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field

from . import __version__
from .audit import AuditLog
from .config import Settings, load_settings
from .passwords import WeakPasswordError, hash_password, verify_password
from .policy import PolicyRequest, evaluate, validate_rules
from .signing import Signer
from .store import Store
from .tokens import TokenError, TokenService
from .totp import SYSTEM_WS, TotpVerifier, new_secret, otpauth_uri
from .vault import Vault, VaultError

# ---------- modelos de entrada ----------
NAME = r"^[A-Za-z0-9_.\-]{1,80}$"


class EncryptIn(BaseModel):
    workspace_id: str = Field(min_length=1, max_length=64)
    name: str = Field(pattern=NAME)
    plaintext: str = Field(min_length=1, max_length=16384)
    actor: str = "system"


class PasswordIn(BaseModel):
    password: str = Field(min_length=1, max_length=512)


class PasswordVerifyIn(PasswordIn):
    hash: str


class SessionIn(BaseModel):
    sub: str
    workspace_id: str
    role: Literal["owner", "admin", "editor", "operator", "viewer"]
    email: str


class SecretRef(BaseModel):
    name: str = Field(pattern=NAME)
    ciphertext: str


class PermitRequestIn(BaseModel):
    workspace_id: str
    actor: str
    server_id: str
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    risk: Literal["read", "write", "destructive", "unknown"] = "unknown"
    run_id: str | None = None
    step_id: str | None = None
    agent_id: str | None = None
    workflow_id: str | None = None
    secret_names: list[str] = Field(default_factory=list)
    approved_by: str | None = None
    # Lecturas automáticas (sincronización): no se anotan en la auditoría. Solo vale para riesgo "read".
    quiet: bool = False


class PermitRedeemIn(BaseModel):
    permit: str
    server_id: str
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    secrets: list[SecretRef] = Field(default_factory=list)


class PoliciesIn(BaseModel):
    rules: list[dict[str, Any]]
    actor: str = "system"


class AuditIn(BaseModel):
    workspace_id: str
    actor: str
    action: str = Field(pattern=r"^[a-z0-9_.]{2,60}$")
    object: str = Field(max_length=200)
    data: dict[str, Any] = Field(default_factory=dict)


class TokenVerifyIn(BaseModel):
    token: str


class TotpEnrollIn(BaseModel):
    user_id: str = Field(min_length=1, max_length=64)
    account: str = Field(min_length=1, max_length=200)
    issuer: str = Field(default="Nodaria Connect IA", max_length=80)


class TotpVerifyIn(BaseModel):
    user_id: str = Field(min_length=1, max_length=64)
    ciphertext: str = Field(min_length=10, max_length=1000)
    code: str = Field(min_length=6, max_length=8)


# ---------- aplicación ----------
def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    store = Store(settings.data_dir / "shield.db")
    signer = Signer.load_or_create(settings.data_dir / "signing_ed25519.pem")
    vault = Vault(store, settings.master_key)
    tokens = TokenService(signer, store, settings.issuer, settings.session_ttl, settings.permit_ttl)
    audit = AuditLog(store, signer)
    totp = TotpVerifier(store)

    app = FastAPI(title="Connect Shield", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store

    def service_auth(x_service_token: str = Header(default="")) -> None:
        if not hmac.compare_digest(x_service_token.encode(), settings.service_token.encode()):
            raise HTTPException(status_code=401, detail="Token de servicio no válido")

    guarded = [Depends(service_auth)]

    @app.get("/health")
    def health() -> dict:
        return {"ok": True, "service": "shield", "version": __version__}

    @app.get("/v1/jwks")
    def jwks() -> dict:
        return signer.jwks()

    # ----- claves -----
    @app.post("/v1/workspaces/{workspace_id}/keys/init", dependencies=guarded)
    def keys_init(workspace_id: str) -> dict:
        return {"key_id": vault.ensure_key(workspace_id)}

    @app.post("/v1/workspaces/{workspace_id}/keys/rotate", dependencies=guarded)
    def keys_rotate(workspace_id: str, actor: str = Query("system")) -> dict:
        key_id = vault.rotate(workspace_id)
        audit.append(workspace_id, actor, "key.rotated", f"key:{key_id}")
        return {"key_id": key_id}

    # ----- secretos -----
    @app.post("/v1/secrets/encrypt", dependencies=guarded)
    def secrets_encrypt(body: EncryptIn) -> dict:
        ct = vault.encrypt(body.workspace_id, body.name, body.plaintext)
        audit.append(body.workspace_id, body.actor, "secret.stored", f"secret:{body.name}")
        return {"ciphertext": ct}

    # ----- contraseñas -----
    @app.post("/v1/passwords/hash", dependencies=guarded)
    def passwords_hash(body: PasswordIn) -> dict:
        try:
            return {"hash": hash_password(body.password)}
        except WeakPasswordError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/v1/passwords/verify", dependencies=guarded)
    def passwords_verify(body: PasswordVerifyIn) -> dict:
        ok, rehash = verify_password(body.password, body.hash)
        return {"valid": ok, "needs_rehash": rehash}

    # ----- segundo factor (TOTP) -----
    def _totp_name(user_id: str) -> str:
        return f"totp.{user_id}"

    @app.post("/v1/totp/enroll", dependencies=guarded)
    def totp_enroll(body: TotpEnrollIn) -> dict:
        """Crea un secreto nuevo. Se devuelve en claro UNA vez (para el QR) junto a su versión cifrada."""
        secret = new_secret()
        ct = vault.encrypt(SYSTEM_WS, _totp_name(body.user_id), secret)
        return {"secret": secret, "uri": otpauth_uri(secret, body.account, body.issuer), "ciphertext": ct}

    @app.post("/v1/totp/verify", dependencies=guarded)
    def totp_verify(body: TotpVerifyIn) -> dict:
        try:
            secret = vault.decrypt(SYSTEM_WS, _totp_name(body.user_id), body.ciphertext)
        except VaultError:
            return {"valid": False}
        return {"valid": totp.verify(body.user_id, secret, body.code)}

    # ----- sesiones -----
    @app.post("/v1/sessions/issue", dependencies=guarded)
    def sessions_issue(body: SessionIn) -> dict:
        token, ttl = tokens.issue_session(body.sub, body.workspace_id, body.role, body.email)
        audit.append(body.workspace_id, body.sub, "session.issued", f"user:{body.sub}", {"role": body.role})
        return {"token": token, "expires_in": ttl}

    @app.post("/v1/sessions/verify", dependencies=guarded)
    def sessions_verify(body: TokenVerifyIn) -> dict:
        try:
            return {"valid": True, "claims": tokens.verify_session(body.token)}
        except TokenError as exc:
            return {"valid": False, "error": str(exc)}

    # ----- políticas -----
    def _rules(workspace_id: str) -> list[dict]:
        row = store.execute("SELECT rules_json FROM policies WHERE workspace_id=?", (workspace_id,)).fetchone()
        return json.loads(row["rules_json"]) if row else []

    @app.get("/v1/workspaces/{workspace_id}/policies", dependencies=guarded)
    def policies_get(workspace_id: str) -> dict:
        return {"rules": _rules(workspace_id)}

    @app.put("/v1/workspaces/{workspace_id}/policies", dependencies=guarded)
    def policies_put(workspace_id: str, body: PoliciesIn) -> dict:
        try:
            rules = validate_rules(body.rules)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        store.execute(
            "INSERT INTO policies (workspace_id, rules_json) VALUES (?, ?) "
            "ON CONFLICT(workspace_id) DO UPDATE SET rules_json=excluded.rules_json, "
            "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            (workspace_id, json.dumps(rules)),
        )
        audit.append(workspace_id, body.actor, "policy.updated", "policies", {"count": len(rules)})
        return {"rules": rules}

    # ----- permisos de herramienta -----
    @app.post("/v1/permits/request", dependencies=guarded)
    def permits_request(body: PermitRequestIn) -> dict:
        result = evaluate(
            _rules(body.workspace_id),
            PolicyRequest(body.server_id, body.tool, body.risk, body.agent_id, body.workflow_id),
        )
        decision = result.decision
        if decision == "ask" and body.approved_by:
            decision = "allow"
        detail = {"server": body.server_id, "tool": body.tool, "risk": body.risk, "run": body.run_id,
                  "step": body.step_id, "reason": result.reason, "approved_by": body.approved_by}
        obj = f"tool:{body.server_id}/{body.tool}"
        quiet = body.quiet and body.risk == "read"
        if decision != "allow":
            audit.append(body.workspace_id, body.actor, f"permit.{decision}", obj, detail)
            return {"decision": decision, "reason": result.reason}
        permit, claims = tokens.issue_permit(
            workspace_id=body.workspace_id, actor=body.actor, run_id=body.run_id, step_id=body.step_id,
            server_id=body.server_id, tool=body.tool, args=body.args, secret_names=body.secret_names,
            decision_reason=result.reason, approved_by=body.approved_by, quiet=quiet,
        )
        if not quiet:
            audit.append(body.workspace_id, body.actor, "permit.issued", obj, {**detail, "jti": claims["jti"]})
        return {"decision": "allow", "reason": result.reason, "permit": permit, "expires_at": claims["exp"]}

    @app.post("/v1/permits/redeem", dependencies=guarded)
    def permits_redeem(body: PermitRedeemIn) -> dict:
        try:
            claims = tokens.redeem_permit(body.permit, server_id=body.server_id, tool=body.tool, args=body.args)
        except TokenError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        allowed = set(claims.get("secrets") or [])
        out: dict[str, str] = {}
        for ref in body.secrets:
            if ref.name not in allowed:
                raise HTTPException(status_code=403, detail=f"El permiso no incluye el secreto '{ref.name}'")
            try:
                out[ref.name] = vault.decrypt(claims["ws"], ref.name, ref.ciphertext)
            except VaultError as exc:
                raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not claims.get("q"):
            audit.append(claims["ws"], claims["sub"], "permit.redeemed", f"tool:{body.server_id}/{body.tool}",
                         {"jti": claims["jti"], "secrets_used": sorted(out)})
        return {"ok": True, "workspace_id": claims["ws"], "secrets": out}

    # ----- auditoría -----
    @app.post("/v1/audit", dependencies=guarded)
    def audit_append(body: AuditIn) -> dict:
        return audit.append(body.workspace_id, body.actor, body.action, body.object, body.data)

    @app.get("/v1/audit", dependencies=guarded)
    def audit_list(workspace_id: str, limit: int = 100, before_seq: int | None = None) -> dict:
        return {"events": audit.list(workspace_id, limit, before_seq)}

    @app.get("/v1/audit/verify", dependencies=guarded)
    def audit_verify() -> dict:
        return audit.verify()

    return app


def app_factory() -> FastAPI:
    """Punto de entrada para uvicorn: `uvicorn shield.main:app_factory --factory`."""
    return create_app()
