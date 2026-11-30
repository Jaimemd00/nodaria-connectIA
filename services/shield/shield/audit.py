"""Registro de auditoría encadenado y firmado.

Cada evento guarda el hash del anterior. hash = SHA-256(prev_hash || JSON canónico del evento),
y la firma Ed25519 cubre ese hash. Borrar, reordenar o editar un evento rompe la cadena y
verify() señala el primer evento afectado.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from .signing import Signer
from .store import Store

GENESIS = "0" * 64


def _canonical(ts: str, workspace_id: str, actor: str, action: str, obj: str, data: Any) -> bytes:
    return json.dumps(
        {"ts": ts, "ws": workspace_id, "actor": actor, "action": action, "object": obj, "data": data},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    ).encode()


class AuditLog:
    def __init__(self, store: Store, signer: Signer):
        self.store = store
        self.signer = signer

    def append(self, workspace_id: str, actor: str, action: str, obj: str, data: Any | None = None) -> dict:
        data = data or {}
        ts = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        with self.store.transaction() as tx:
            row = tx.execute("SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1").fetchone()
            prev = row["hash"] if row else GENESIS
            digest = hashlib.sha256(prev.encode() + _canonical(ts, workspace_id, actor, action, obj, data)).hexdigest()
            sig = self.signer.sign(digest.encode())
            cur = tx.execute(
                "INSERT INTO audit_events (ts, workspace_id, actor, action, object, data_json, prev_hash, hash, signature)"
                " VALUES (?,?,?,?,?,?,?,?,?)",
                (ts, workspace_id, actor, action, obj, json.dumps(data, ensure_ascii=False), prev, digest, sig),
            )
            seq = cur.lastrowid
        return {"seq": seq, "ts": ts, "hash": digest}

    def list(self, workspace_id: str, limit: int = 100, before_seq: int | None = None) -> list[dict]:
        sql = "SELECT * FROM audit_events WHERE workspace_id=?"
        params: list[Any] = [workspace_id]
        if before_seq:
            sql += " AND seq < ?"
            params.append(before_seq)
        sql += " ORDER BY seq DESC LIMIT ?"
        params.append(max(1, min(limit, 500)))
        rows = self.store.execute(sql, tuple(params)).fetchall()
        return [
            {
                "seq": r["seq"], "ts": r["ts"], "actor": r["actor"], "action": r["action"],
                "object": r["object"], "data": json.loads(r["data_json"]), "hash": r["hash"],
            }
            for r in rows
        ]

    def verify(self) -> dict:
        """Recorre la cadena completa. Devuelve {"ok": bool, "count": n, "broken_at": seq|None}."""
        prev = GENESIS
        count = 0
        for r in self.store.execute("SELECT * FROM audit_events ORDER BY seq ASC"):
            count += 1
            data = json.loads(r["data_json"])
            expected = hashlib.sha256(
                prev.encode() + _canonical(r["ts"], r["workspace_id"], r["actor"], r["action"], r["object"], data)
            ).hexdigest()
            if r["prev_hash"] != prev or r["hash"] != expected or not self.signer.verify(expected.encode(), r["signature"]):
                return {"ok": False, "count": count, "broken_at": r["seq"]}
            prev = r["hash"]
        return {"ok": True, "count": count, "broken_at": None}
