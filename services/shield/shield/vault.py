"""Cifrado en sobre de secretos.

- Cada workspace tiene una o varias claves de datos (DEK) de 256 bits.
- Las DEK se guardan envueltas (cifradas) con la clave maestra (KEK), que nunca toca disco
  junto a ellas: viene del entorno o de un fichero aparte.
- Los secretos se cifran con AES-256-GCM usando la DEK activa. Los datos asociados (AAD)
  atan el texto cifrado a su workspace y a su nombre: un texto cifrado copiado a otro
  workspace o renombrado no se puede descifrar.
- Rotar crea una DEK nueva activa; las antiguas siguen sirviendo para descifrar.

Formato del texto cifrado:  v1.<key_id>.<nonce_b64url>.<ciphertext_b64url>
"""

from __future__ import annotations

import base64
import os
import secrets

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .store import Store

FORMAT_VERSION = "v1"


class VaultError(Exception):
    pass


def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class Vault:
    def __init__(self, store: Store, master_key: bytes):
        if len(master_key) != 32:
            raise VaultError("La clave maestra debe tener 32 bytes")
        self._store = store
        self._kek = AESGCM(master_key)

    # ---------- claves de datos ----------
    def _wrap_aad(self, workspace_id: str, key_id: str) -> bytes:
        return f"dek:{workspace_id}:{key_id}".encode()

    def ensure_key(self, workspace_id: str) -> str:
        row = self._store.execute(
            "SELECT key_id FROM data_keys WHERE workspace_id=? AND active=1", (workspace_id,)
        ).fetchone()
        return row["key_id"] if row else self.rotate(workspace_id)

    def rotate(self, workspace_id: str) -> str:
        key_id = secrets.token_hex(8)
        dek = AESGCM.generate_key(bit_length=256)
        nonce = os.urandom(12)
        wrapped = self._kek.encrypt(nonce, dek, self._wrap_aad(workspace_id, key_id))
        with self._store.transaction() as tx:
            tx.execute("UPDATE data_keys SET active=0 WHERE workspace_id=?", (workspace_id,))
            tx.execute(
                "INSERT INTO data_keys (workspace_id, key_id, wrapped, nonce, active) VALUES (?,?,?,?,1)",
                (workspace_id, key_id, wrapped, nonce),
            )
        return key_id

    def _dek(self, workspace_id: str, key_id: str) -> AESGCM:
        row = self._store.execute(
            "SELECT wrapped, nonce FROM data_keys WHERE workspace_id=? AND key_id=?",
            (workspace_id, key_id),
        ).fetchone()
        if not row:
            raise VaultError("Clave de datos desconocida para este workspace")
        try:
            dek = self._kek.decrypt(row["nonce"], row["wrapped"], self._wrap_aad(workspace_id, key_id))
        except InvalidTag as exc:
            raise VaultError("No se pudo desenvolver la clave de datos (clave maestra incorrecta)") from exc
        return AESGCM(dek)

    # ---------- secretos ----------
    @staticmethod
    def _secret_aad(workspace_id: str, name: str) -> bytes:
        return f"secret:{workspace_id}:{name}".encode()

    def encrypt(self, workspace_id: str, name: str, plaintext: str) -> str:
        key_id = self.ensure_key(workspace_id)
        nonce = os.urandom(12)
        ct = self._dek(workspace_id, key_id).encrypt(
            nonce, plaintext.encode(), self._secret_aad(workspace_id, name)
        )
        return ".".join([FORMAT_VERSION, key_id, _b64e(nonce), _b64e(ct)])

    def decrypt(self, workspace_id: str, name: str, token: str) -> str:
        try:
            version, key_id, nonce_s, ct_s = token.split(".")
        except ValueError as exc:
            raise VaultError("Formato de texto cifrado no válido") from exc
        if version != FORMAT_VERSION:
            raise VaultError(f"Versión de formato no soportada: {version}")
        try:
            pt = self._dek(workspace_id, key_id).decrypt(
                _b64d(nonce_s), _b64d(ct_s), self._secret_aad(workspace_id, name)
            )
        except InvalidTag as exc:
            raise VaultError("El secreto no se pudo descifrar: manipulado o de otro workspace") from exc
        return pt.decode()

    def reencrypt(self, workspace_id: str, name: str, token: str) -> str:
        """Descifra con la clave antigua y vuelve a cifrar con la activa (tras una rotación)."""
        return self.encrypt(workspace_id, name, self.decrypt(workspace_id, name, token))
