"""Rota la clave maestra (KEK) de Shield: vuelve a envolver todas las claves de datos con una nueva.

Los secretos no cambian (están cifrados con las claves de datos, no con la KEK), así que
no hay que tocar Postgres. Uso, con Shield parado:

    python -m shield.rotate_kek /ruta/a/nueva_clave

La clave actual se lee como siempre (SHIELD_MASTER_KEY o SHIELD_MASTER_KEY_FILE).
Antes de escribir nada se comprueba que todas las claves se pueden desenvolver.
"""

from __future__ import annotations

import base64
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import load_settings
from .store import Store


def _read_key(path: str) -> bytes:
    key = base64.b64decode(Path(path).read_text().strip(), validate=True)
    if len(key) != 32:
        raise SystemExit("La nueva clave debe ser de 32 bytes en base64 (openssl rand -base64 32)")
    return key


def rotate(store: Store, old_key: bytes, new_key: bytes) -> int:
    old, new = AESGCM(old_key), AESGCM(new_key)
    rows = store.execute("SELECT workspace_id, key_id, wrapped, nonce FROM data_keys").fetchall()
    rewrapped = []
    for r in rows:
        aad = f"dek:{r['workspace_id']}:{r['key_id']}".encode()
        dek = old.decrypt(r["nonce"], r["wrapped"], aad)  # falla si la clave actual no es la correcta
        nonce = os.urandom(12)
        rewrapped.append((new.encrypt(nonce, dek, aad), nonce, r["workspace_id"], r["key_id"]))
    with store.transaction() as tx:
        for wrapped, nonce, ws, kid in rewrapped:
            tx.execute("UPDATE data_keys SET wrapped=?, nonce=? WHERE workspace_id=? AND key_id=?", (wrapped, nonce, ws, kid))
    return len(rewrapped)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    settings = load_settings()
    new_key = _read_key(sys.argv[1])
    if new_key == settings.master_key:
        raise SystemExit("La nueva clave es igual a la actual")
    store = Store(settings.data_dir / "shield.db")
    n = rotate(store, settings.master_key, new_key)
    print(f"Clave maestra rotada: {n} claves de datos re-envueltas. Sustituye ahora el fichero de la clave y arranca Shield.")


if __name__ == "__main__":
    main()
