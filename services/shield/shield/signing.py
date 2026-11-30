"""Clave de firma Ed25519 de Shield.

Firma tokens de sesión, permisos de herramienta y eventos de auditoría.
La clave privada se genera la primera vez y se guarda en el directorio de datos con
permisos 600. La clave pública se publica como JWKS para que la API y la pasarela
verifiquen firmas sin preguntar a Shield.
"""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


class Signer:
    def __init__(self, private_key: Ed25519PrivateKey):
        self.private_key = private_key
        self.public_key: Ed25519PublicKey = private_key.public_key()
        raw = self.public_key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        self._raw_public = raw
        self.kid = hashlib.sha256(raw).hexdigest()[:16]

    @classmethod
    def load_or_create(cls, path: Path) -> "Signer":
        if path.exists():
            key = serialization.load_pem_private_key(path.read_bytes(), password=None)
            if not isinstance(key, Ed25519PrivateKey):
                raise ValueError("La clave de firma no es Ed25519")
            return cls(key)
        key = Ed25519PrivateKey.generate()
        pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(pem)
        return cls(key)

    def sign(self, data: bytes) -> str:
        return _b64e(self.private_key.sign(data))

    def verify(self, data: bytes, signature_b64: str) -> bool:
        from cryptography.exceptions import InvalidSignature

        try:
            sig = base64.urlsafe_b64decode(signature_b64 + "=" * (-len(signature_b64) % 4))
            self.public_key.verify(sig, data)
            return True
        except (InvalidSignature, ValueError):
            return False

    def jwks(self) -> dict:
        return {
            "keys": [
                {"kty": "OKP", "crv": "Ed25519", "x": _b64e(self._raw_public), "kid": self.kid, "alg": "EdDSA", "use": "sig"}
            ]
        }
