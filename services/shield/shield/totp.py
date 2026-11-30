"""Segundo factor con códigos temporales (TOTP, RFC 6238), sin dependencias externas.

- El secreto de cada usuario se cifra con una clave de datos de sistema del Vault
  (AAD = usuario), así que la base principal solo guarda texto cifrado.
- Un código ya usado no se acepta otra vez (protección contra repetición).
- Se acepta una ventana de ±1 paso (30 s) para relojes algo desajustados.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote

from .store import Store

STEP = 30
DIGITS = 6
SYSTEM_WS = "__system__"


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _key(secret_b32: str) -> bytes:
    return base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8), casefold=True)


def code_at(secret_b32: str, counter: int) -> str:
    digest = hmac.new(_key(secret_b32), struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**DIGITS).zfill(DIGITS)


def otpauth_uri(secret_b32: str, account: str, issuer: str) -> str:
    label = quote(f"{issuer}:{account}")
    return f"otpauth://totp/{label}?secret={secret_b32}&issuer={quote(issuer)}&algorithm=SHA1&digits={DIGITS}&period={STEP}"


class TotpVerifier:
    def __init__(self, store: Store):
        self.store = store
        store.execute(
            "CREATE TABLE IF NOT EXISTS totp_used (user_id TEXT PRIMARY KEY, counter INTEGER NOT NULL)"
        )

    def verify(self, user_id: str, secret_b32: str, code: str, now: float | None = None) -> bool:
        code = code.strip().replace(" ", "")
        if len(code) != DIGITS or not code.isdigit():
            return False
        current = int((now if now is not None else time.time()) // STEP)
        row = self.store.execute("SELECT counter FROM totp_used WHERE user_id=?", (user_id,)).fetchone()
        last = row["counter"] if row else -1
        for counter in (current - 1, current, current + 1):
            if counter <= last:
                continue
            if hmac.compare_digest(code_at(secret_b32, counter), code):
                self.store.execute(
                    "INSERT INTO totp_used (user_id, counter) VALUES (?, ?) "
                    "ON CONFLICT(user_id) DO UPDATE SET counter=excluded.counter",
                    (user_id, counter),
                )
                return True
        return False
