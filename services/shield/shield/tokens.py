"""Tokens firmados con Ed25519 (JWT EdDSA): sesiones de usuario y permisos de herramienta.

Un permiso autoriza UNA llamada concreta: workspace, servidor, herramienta y el hash de
los argumentos exactos. Caduca en segundos y solo se puede canjear una vez.
"""

from __future__ import annotations

import hashlib
import json
import secrets
import time
from typing import Any

import jwt

from .signing import Signer
from .store import Store

ROLES = ("owner", "admin", "editor", "operator", "viewer")


class TokenError(Exception):
    pass


def args_digest(args: Any) -> str:
    canonical = json.dumps(args if args is not None else {}, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


class TokenService:
    def __init__(self, signer: Signer, store: Store, issuer: str, session_ttl: int, permit_ttl: int):
        self.signer = signer
        self.store = store
        self.issuer = issuer
        self.session_ttl = session_ttl
        self.permit_ttl = permit_ttl

    def _encode(self, claims: dict) -> str:
        return jwt.encode(claims, self.signer.private_key, algorithm="EdDSA", headers={"kid": self.signer.kid})

    def _decode(self, token: str, audience: str) -> dict:
        try:
            return jwt.decode(
                token,
                self.signer.public_key,
                algorithms=["EdDSA"],
                audience=audience,
                issuer=self.issuer,
                options={"require": ["exp", "iat", "jti", "aud", "iss"]},
            )
        except jwt.PyJWTError as exc:
            raise TokenError(f"Token no válido: {exc}") from exc

    # ---------- sesiones ----------
    def issue_session(self, sub: str, workspace_id: str, role: str, email: str) -> tuple[str, int]:
        if role not in ROLES:
            raise TokenError(f"Rol desconocido: {role}")
        now = int(time.time())
        claims = {
            "iss": self.issuer,
            "aud": "connect-api",
            "sub": sub,
            "ws": workspace_id,
            "role": role,
            "email": email,
            "iat": now,
            "exp": now + self.session_ttl,
            "jti": secrets.token_hex(12),
        }
        return self._encode(claims), self.session_ttl

    def verify_session(self, token: str) -> dict:
        return self._decode(token, "connect-api")

    # ---------- permisos ----------
    def issue_permit(self, *, workspace_id: str, actor: str, run_id: str | None, step_id: str | None,
                     server_id: str, tool: str, args: Any, secret_names: list[str], decision_reason: str,
                     approved_by: str | None = None, quiet: bool = False) -> tuple[str, dict]:
        now = int(time.time())
        claims = {
            "iss": self.issuer,
            "aud": "connect-gateway",
            "sub": actor,
            "ws": workspace_id,
            "run": run_id,
            "step": step_id,
            "srv": server_id,
            "tool": tool,
            "args": args_digest(args),
            "secrets": sorted(set(secret_names)),
            "why": decision_reason,
            "apr": approved_by,
            "q": quiet,
            "iat": now,
            "exp": now + self.permit_ttl,
            "jti": secrets.token_hex(16),
        }
        return self._encode(claims), claims

    def redeem_permit(self, token: str, *, server_id: str, tool: str, args: Any) -> dict:
        """Verifica firma, caducidad y que el permiso es para ESTA llamada; lo marca como usado."""
        claims = self._decode(token, "connect-gateway")
        if claims.get("srv") != server_id or claims.get("tool") != tool:
            raise TokenError("El permiso no corresponde a este servidor o herramienta")
        if claims.get("args") != args_digest(args):
            raise TokenError("Los argumentos no coinciden con los autorizados")
        now = int(time.time())
        with self.store.transaction() as tx:
            tx.execute("DELETE FROM used_permits WHERE exp < ?", (now,))
            try:
                tx.execute("INSERT INTO used_permits (jti, exp) VALUES (?, ?)", (claims["jti"], claims["exp"]))
            except Exception as exc:  # sqlite3.IntegrityError
                raise TokenError("Este permiso ya se ha usado") from exc
        return claims
