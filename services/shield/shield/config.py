"""Configuración de Shield, leída del entorno.

Variables:
  SHIELD_MASTER_KEY        clave maestra (KEK) en base64, 32 bytes
  SHIELD_MASTER_KEY_FILE   alternativa: ruta a un fichero con la clave en base64 (recomendado en producción)
  SHIELD_SERVICE_TOKEN     token compartido que la API presenta en la cabecera X-Service-Token
  SHIELD_DATA_DIR          carpeta para la base SQLite de Shield y la clave de firma Ed25519
  SHIELD_SESSION_TTL       segundos de vida de un token de sesión (por defecto 900 = 15 min)
  SHIELD_PERMIT_TTL        segundos de vida de un permiso de herramienta (por defecto 60)
"""

from __future__ import annotations

import base64
import os
from dataclasses import dataclass
from pathlib import Path


class ConfigError(RuntimeError):
    pass


@dataclass(frozen=True)
class Settings:
    master_key: bytes
    service_token: str
    data_dir: Path
    session_ttl: int = 900
    permit_ttl: int = 60
    issuer: str = "nodaria-connect-shield"


def _load_master_key() -> bytes:
    raw = os.environ.get("SHIELD_MASTER_KEY", "").strip()
    path = os.environ.get("SHIELD_MASTER_KEY_FILE", "").strip()
    if not raw and path:
        raw = Path(path).read_text().strip()
    if not raw:
        raise ConfigError("Falta SHIELD_MASTER_KEY o SHIELD_MASTER_KEY_FILE")
    try:
        key = base64.b64decode(raw, validate=True)
    except Exception as exc:  # noqa: BLE001
        raise ConfigError("SHIELD_MASTER_KEY no es base64 válido") from exc
    if len(key) != 32:
        raise ConfigError("SHIELD_MASTER_KEY debe tener 32 bytes (AES-256)")
    return key


def load_settings() -> Settings:
    token = os.environ.get("SHIELD_SERVICE_TOKEN", "").strip()
    if len(token) < 32:
        raise ConfigError("SHIELD_SERVICE_TOKEN debe tener al menos 32 caracteres")
    data_dir = Path(os.environ.get("SHIELD_DATA_DIR", "./data")).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    return Settings(
        master_key=_load_master_key(),
        service_token=token,
        data_dir=data_dir,
        session_ttl=int(os.environ.get("SHIELD_SESSION_TTL", "900")),
        permit_ttl=int(os.environ.get("SHIELD_PERMIT_TTL", "60")),
    )
