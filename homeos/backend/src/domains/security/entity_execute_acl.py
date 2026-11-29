from __future__ import annotations

from typing import Any

from ...platform.core.entity.entity_domain import get_entity_domain
from ...platform.core.http.errors import api_error, forbidden
from ...platform.security.entity_access import is_entity_allowed


def _dedup_targets(targets: list[dict[str, Any]] | None) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for target in targets or []:
        entity_id = (target or {}).get("entityId")
        if not entity_id:
            continue
        domain = (target or {}).get("domain") or get_entity_domain(entity_id)
        key = f"{entity_id}|{domain}"
        if key in seen:
            continue
        seen.add(key)
        out.append((entity_id, domain))
    return out


def assert_entity_targets_execute_authorized(
    targets: list[dict[str, Any]] | None,
    actor: dict[str, Any] | None,
) -> None:
    """实体级白名单校验（当前恒放行，见模块 docstring）。"""
    if not actor:
        return
    restrictions = actor.get("restrictions")
    restrictions = restrictions if isinstance(restrictions, list) else []
    if not restrictions:
        return

    dedup = _dedup_targets(targets)
    if dedup and not all(is_entity_allowed(entity_id, restrictions) for entity_id, _ in dedup):
        forbidden(api_error("ACCESS_ENTITY_DENIED"))
