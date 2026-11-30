"""Motor de políticas: decide si una llamada a herramienta se permite, se pregunta o se deniega.

Reglas (las guarda Shield por workspace):
  {"scope": "workspace" | "agent" | "workflow", "scope_id": "<id o null>",
   "server_id": "<id o *>", "tool": "<nombre o *>", "decision": "allow" | "ask" | "deny"}

Precedencia: gana la regla más específica.
  1. ámbito: workflow > agent > workspace
  2. herramienta exacta > comodín
  3. servidor exacto > comodín
A igual especificidad gana la más restrictiva (deny > ask > allow).

Sin regla aplicable, se usa el nivel de riesgo de la herramienta:
  read -> allow · write -> ask · destructive -> ask · desconocido -> ask
Una herramienta destructiva nunca se permite sin aprobación humana: una regla "allow"
sobre ella se rebaja a "ask".
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Decision = Literal["allow", "ask", "deny"]
Risk = Literal["read", "write", "destructive", "unknown"]

_SCOPE_RANK = {"workflow": 3, "agent": 2, "workspace": 1}
_STRICTNESS = {"deny": 3, "ask": 2, "allow": 1}
_DEFAULT_BY_RISK: dict[str, Decision] = {"read": "allow", "write": "ask", "destructive": "ask", "unknown": "ask"}


@dataclass(frozen=True)
class PolicyRequest:
    server_id: str
    tool: str
    risk: Risk = "unknown"
    agent_id: str | None = None
    workflow_id: str | None = None


@dataclass(frozen=True)
class PolicyResult:
    decision: Decision
    reason: str


def _matches(rule: dict, req: PolicyRequest) -> bool:
    scope = rule.get("scope", "workspace")
    sid = rule.get("scope_id")
    if scope == "agent" and (req.agent_id is None or sid != req.agent_id):
        return False
    if scope == "workflow" and (req.workflow_id is None or sid != req.workflow_id):
        return False
    if rule.get("server_id", "*") not in ("*", req.server_id):
        return False
    if rule.get("tool", "*") not in ("*", req.tool):
        return False
    return rule.get("decision") in _STRICTNESS


def _specificity(rule: dict) -> tuple[int, int, int]:
    return (
        _SCOPE_RANK.get(rule.get("scope", "workspace"), 0),
        0 if rule.get("tool", "*") == "*" else 1,
        0 if rule.get("server_id", "*") == "*" else 1,
    )


def evaluate(rules: list[dict], req: PolicyRequest) -> PolicyResult:
    candidates = [r for r in rules if _matches(r, req)]
    if candidates:
        best = max(_specificity(r) for r in candidates)
        top = [r for r in candidates if _specificity(r) == best]
        rule = max(top, key=lambda r: _STRICTNESS[r["decision"]])
        decision: Decision = rule["decision"]
        reason = f"regla {rule.get('scope', 'workspace')}:{rule.get('server_id', '*')}/{rule.get('tool', '*')}"
    else:
        decision = _DEFAULT_BY_RISK.get(req.risk, "ask")
        reason = f"por defecto según riesgo '{req.risk}'"

    if req.risk == "destructive" and decision == "allow":
        return PolicyResult("ask", reason + " (rebajada: herramienta destructiva requiere aprobación)")
    return PolicyResult(decision, reason)


VALID_DECISIONS = set(_STRICTNESS)
VALID_SCOPES = set(_SCOPE_RANK)


def validate_rules(rules: list[dict]) -> list[dict]:
    clean = []
    for i, r in enumerate(rules):
        if r.get("decision") not in VALID_DECISIONS:
            raise ValueError(f"Regla {i}: decisión no válida")
        scope = r.get("scope", "workspace")
        if scope not in VALID_SCOPES:
            raise ValueError(f"Regla {i}: ámbito no válido")
        if scope != "workspace" and not r.get("scope_id"):
            raise ValueError(f"Regla {i}: el ámbito '{scope}' necesita scope_id")
        clean.append({
            "scope": scope,
            "scope_id": r.get("scope_id"),
            "server_id": r.get("server_id", "*") or "*",
            "tool": r.get("tool", "*") or "*",
            "decision": r["decision"],
        })
    return clean
