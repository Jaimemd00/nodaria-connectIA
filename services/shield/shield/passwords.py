"""Contraseñas con Argon2id."""

from __future__ import annotations

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

# Parámetros pensados para un VPS pequeño: ~64 MiB y 3 pasadas (recomendación OWASP).
_hasher = PasswordHasher(time_cost=3, memory_cost=64 * 1024, parallelism=2)

MIN_LENGTH = 10


class WeakPasswordError(ValueError):
    pass


def hash_password(password: str) -> str:
    if len(password) < MIN_LENGTH:
        raise WeakPasswordError(f"La contraseña debe tener al menos {MIN_LENGTH} caracteres")
    return _hasher.hash(password)


def verify_password(password: str, hashed: str) -> tuple[bool, bool]:
    """Devuelve (válida, necesita_rehash)."""
    try:
        _hasher.verify(hashed, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False, False
    return True, _hasher.check_needs_rehash(hashed)
