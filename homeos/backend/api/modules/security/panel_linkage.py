"""HA 联动执行：模式动作加载、带校验的执行与补偿、批量服务调用。

本模块只负责「把动作发出去并如实记账」：白名单拦截、三态校验（成功 / 失败 /
未确认）、逆序补偿都在这一层闭环。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from .bus import LocalEventBus
from .layout import (
    load_active_project_layout,
    schedule_security_event,
)
from .linkage_policy import build_inverse_action, is_replayable_action, linkage_service_allowed
from ..devices.commands.verification import describe_service_verification
from ...platform.entity.domain import get_entity_domain

logger = logging.getLogger("homeos.security.panel")


class SecurityLinkageHelper:
    def __init__(self, session_factory, ha_connector, bus: LocalEventBus) -> None:
        self._session_factory = session_factory
        self._ha = ha_connector
        self._bus = bus

    async def load_security_mode_actions(self, mode: str) -> list[dict[str, Any]]:
        _, layout = await asyncio.to_thread(load_active_project_layout, self._session_factory)
        security_modes = layout.get("securityModes")
        if isinstance(security_modes, list):
            for item in security_modes:
                if isinstance(item, dict) and item.get("key") == mode:
                    actions = item.get("actions")
                    return actions if isinstance(actions, list) else []
        return []

    async def execute_ha_actions(
        self, actions: list[dict[str, Any]], label: str, failure_event_type: str
    ) -> dict[str, Any]:
        if not actions:
            return {
                "executed": 0,
                "failed": 0,
                "failedItems": [],
                "appliedItems": [],
                "irreversibleItems": [],
                "unverifiedItems": [],
                "verified": 0,
                "unverified": 0,
            }

        status = await self._ha.get_status()
        if not status.get("connected"):
            logger.warning("%s 联动动作跳过:HA 未连接", label)
            return {
                "executed": 0,
                "failed": len(actions),
                "failedItems": [
                    {"entity_id": a.get("entity_id"), "message": "HA 未连接，联动动作未执行"} for a in actions
                ],
                "appliedItems": [],
                "irreversibleItems": [],
                "unverifiedItems": [],
                "verified": 0,
                "unverified": len(actions),
            }

        executed = 0
        failed = 0
        verified_count = 0
        unverified_count = 0
        failed_items: list[dict[str, Any]] = []
        applied_items: list[dict[str, Any]] = []
        irreversible_items: list[dict[str, Any]] = []
        unverified_items: list[dict[str, Any]] = []
        for act in actions:
            entity_id = str(act.get("entity_id") or "").strip()
            service = str(act.get("service") or "").strip()
            if not entity_id or not service:
                continue
            domain = act.get("domain") or get_entity_domain(entity_id)
            service_data = act.get("service_data") or {}
            # 白名单：联动动作来自可被任意编辑的布局，无法静态审计的服务（script / scene / shell_command / lock.unlock …）一律不执行。
            if not linkage_service_allowed(str(domain), service):
                failed += 1
                message = "该服务的联动执行未被允许（不在安防联动白名单内）"
                failed_items.append({"entity_id": entity_id, "message": message})
                logger.warning("%s 联动被白名单拒绝 [%s]: %s.%s", label, entity_id, domain, service)
                schedule_security_event(
                    self._session_factory,
                    failure_event_type,
                    f"{label} 联动被拒绝 [{entity_id}]: {domain}.{service} 不在白名单内",
                    entity_id=entity_id,
                )
                continue
            try:
                response = await self._ha.call_service(domain, service, entity_id, service_data)
                verification = await self._verify_action(str(domain), service, entity_id, service_data, response)
                if verification.get("verified") is False:
                    # HA 对「实体离线 / 被跳过」也可能回 200；状态明确不一致时绝不能记成功。
                    failed += 1
                    message = f"设备状态未按预期变化（{verification.get('reason') or 'state_mismatch'}）"
                    failed_items.append({"entity_id": entity_id, "message": message})
                    logger.warning("%s 联动失败 [%s]: %s", label, entity_id, message)
                    schedule_security_event(
                        self._session_factory,
                        failure_event_type,
                        f"{label} 联动失败 [{entity_id}]: {message}",
                        entity_id=entity_id,
                    )
                    continue
                executed += 1
                if verification.get("verified") is True:
                    verified_count += 1
                elif verification.get("supported"):
                    unverified_count += 1
                    unverified_items.append(
                        {
                            "entity_id": entity_id,
                            "domain": domain,
                            "service": service,
                            "reason": verification.get("reason"),
                        }
                    )
                    schedule_security_event(
                        self._session_factory,
                        "linkage_action_unverified",
                        f"{label} 联动结果未能确认 [{entity_id}]: {verification.get('reason') or 'unverified'}",
                        entity_id=entity_id,
                    )
                inverse = build_inverse_action(str(domain), service, entity_id)
                if inverse is None:
                    irreversible_items.append({"entity_id": entity_id, "domain": domain, "service": service})
                else:
                    applied_items.append(inverse)
            except Exception as exc:
                failed += 1
                message = str(exc)
                failed_items.append({"entity_id": entity_id, "message": message})
                logger.warning("%s 联动失败 [%s]: %s", label, entity_id, message)
                schedule_security_event(
                    self._session_factory,
                    failure_event_type,
                    f"{label} 联动失败 [{entity_id}]: {message}",
                    entity_id=entity_id,
                )
        if executed or failed:
            logger.info("%s 联动: %s 成功, %s 失败", label, executed, failed)
        return {
            "executed": executed,
            "failed": failed,
            "failedItems": failed_items,
            "appliedItems": applied_items,
            "irreversibleItems": irreversible_items,
            "unverifiedItems": unverified_items,
            "verified": verified_count,
            "unverified": unverified_count,
        }

    async def _verify_action(
        self,
        domain: str,
        service: str,
        entity_id: str,
        service_data: dict[str, Any],
        response: Any,
    ) -> dict[str, Any]:
        """按可推导目标校验服务调用是否真的落到设备上（三态）。"""
        verification = describe_service_verification(domain, service, entity_id, service_data, response)
        if not verification.get("supported") or verification.get("verified") is not None:
            return verification
        # 响应里没有目标实体：等一个状态回推再读一次，仍读不到就如实标「未确认」。
        await asyncio.sleep(0.25)
        try:
            state = await self._ha.fetch_entity_state(entity_id)
        except Exception as exc:
            logger.debug("读取联动目标状态失败 [%s]: %s", entity_id, exc)
            return verification
        if not state:
            return verification
        return describe_service_verification(
            domain,
            service,
            entity_id,
            service_data,
            [
                {
                    "entity_id": entity_id,
                    "state": state.get("state"),
                    "attributes": state.get("attributes") or {},
                }
            ],
        )

    async def compensate_applied_actions(self, applied_items: list[dict[str, Any]], label: str) -> dict[str, Any]:
        """逆序回滚已执行的联动动作（只回滚幂等可逆的那些）。

        补偿本身失败必须留痕（事件 + 日志）：一次「布防失败但水阀已经关了」如果连补偿
        也失败，房子就停在第三种状态，用户只能被告知而不是被静默。
        """
        restored = 0
        failed = 0
        failed_items: list[dict[str, Any]] = []
        for item in reversed(applied_items):
            try:
                await self._ha.call_service(item["domain"], item["service"], item["entity_id"], item.get("data") or {})
                restored += 1
            except Exception as exc:
                failed += 1
                message = str(exc)
                failed_items.append({"entity_id": item["entity_id"], "message": message})
                logger.error("%s 补偿失败 [%s]: %s", label, item["entity_id"], message)
                schedule_security_event(
                    self._session_factory,
                    "linkage_compensation_failed",
                    f"{label} 补偿失败 [{item['entity_id']}]: {message}",
                    entity_id=item["entity_id"],
                )
        if restored or failed:
            logger.warning("%s 补偿: %s 已回滚, %s 失败", label, restored, failed)
        return {"restored": restored, "failed": failed, "failedItems": failed_items}

    async def execute_security_mode_actions(
        self,
        mode: str,
        skip_domains: set[str] | None = None,
        *,
        reversible_only: bool = False,
    ) -> dict[str, Any]:
        """执行安防模式的联动动作。

        ``reversible_only=True`` 用于「HA 重连后的重放」：只重放**可逆**动作（灯、窗帘、
        阀门、门锁这类状态型）。``script`` / ``notify`` / ``tts`` / ``shell_command`` 这类
        一次性或不可逆动作重放会变成「每次重连都再发一遍通知 / 再跑一遍脚本」。
        """
        try:
            actions = await self.load_security_mode_actions(mode)
        except Exception as exc:
            message = str(exc)
            logger.error("加载安防联动动作失败，拒绝布防: %s", message)
            return {
                "executed": 0,
                "failed": 1,
                "failedItems": [{"entity_id": "", "message": f"联动配置读取失败: {message}"}],
                "appliedItems": [],
                "irreversibleItems": [],
            }
        if skip_domains:
            # 紧急求助自动布防等场景只跳过冲突域（声/光），门锁、阀门照常执行。
            actions = [
                act
                for act in actions
                if str(act.get("domain") or get_entity_domain(str(act.get("entity_id") or ""))).strip().lower()
                not in skip_domains
            ]
        if reversible_only:
            actions = [act for act in actions if is_replayable_action(act)]
        return await self.execute_ha_actions(actions, f"安防模式 {mode}", "linkage_action_failed")

    async def call_service_batch(
        self,
        items: list[dict[str, Any]],
        label: str,
        failure_event_type: str,
        concurrency: int = 10,
    ) -> dict[str, int]:
        if not items:
            return {"ok": 0, "failed": 0}
        status = await self._ha.get_status()
        if not status.get("connected"):
            logger.warning("%s 跳过:HA 未连接", label)
            return {"ok": 0, "failed": len(items)}

        ok = 0
        failed = 0
        for start in range(0, len(items), concurrency):
            chunk = items[start : start + concurrency]
            results = await asyncio.gather(
                *[
                    self._ha.call_service(
                        item["domain"],
                        item["service"],
                        item["entity_id"],
                        item.get("data") or {},
                    )
                    for item in chunk
                ],
                return_exceptions=True,
            )
            for item, result in zip(chunk, results, strict=False):
                if isinstance(result, BaseException):
                    failed += 1
                    message = str(result)
                    schedule_security_event(
                        self._session_factory,
                        failure_event_type,
                        f"{label} 联动失败 [{item['entity_id']}]: {message}",
                        entity_id=item["entity_id"],
                    )
                else:
                    ok += 1
        return {"ok": ok, "failed": failed}


__all__ = [
    "SecurityLinkageHelper",
]