"""家庭模式单条动作执行与联动去重（从 actions.py 拆出）。

只负责「动作如何下发 / 如何校验结果 / 失败如何重试」，不涉及整轮激活的事务编排。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

from .actions_context import _ActionRunState
from .presets import resolve_action_kind
from .records import build_notify_action_result, build_security_action_result
from .validation import is_action_permitted
from ...devices.commands.verification import describe_service_verification
from ....platform.http.errors import api_error, bad_request

logger = logging.getLogger("homeos.home_mode")

#: 服务调用响应里没有目标实体时（HA 对离线 / 跳过同样返回 200）回读状态的等待时间。WS 状态回推通常 <100ms，留一点余量后仍读不到就按「未确认」处理，而不是伪造成功。
HA_VERIFY_RETRY_DELAY_SECONDS = 0.25


def _read_actions(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as exc:
            logger.warning("家庭模式 actions 字段不是合法 JSON: %s", exc)
            bad_request(api_error("HOME_MODE_CONFIG_PARSE_FAILED"))
        if isinstance(parsed, list):
            return parsed
    bad_request(api_error("HOME_MODE_CONFIG_PARSE_FAILED"))
    return []

def filter_home_mode_actions_for_linkage_dedupe(
    entity_configs: list[dict[str, Any]],
    meta: dict[str, Any] | None,
    sec_cfg: dict[str, Any],
) -> list[dict[str, Any]]:
    """联动去重：过滤与安防 / presence / 天气 / 能源链路重复的动作。"""
    source = (meta or {}).get("source")
    reason = str((meta or {}).get("reason") or "")
    if source == "security":
        return [c for c in entity_configs if resolve_action_kind(c) != "security"]
    if (
        source == "trigger"
        and reason == "all_leave"
        and (sec_cfg.get("autoArmOnEveryoneLeft") or sec_cfg.get("autoUpgradeToAwayOnEveryoneLeft"))
    ):
        return [
            c
            for c in entity_configs
            if resolve_action_kind(c) != "security" or str(c.get("entity_id") or "").strip() != "armed_away"
        ]
    if source == "trigger" and reason.startswith("arrive_home") and sec_cfg.get("autoDisarmOnFirstHome"):
        return [
            c
            for c in entity_configs
            if resolve_action_kind(c) != "security" or str(c.get("entity_id") or "").strip() != "armed_home"
        ]
    if source in ("weather_linkage", "energy_linkage"):
        return [c for c in entity_configs if resolve_action_kind(c) != "security"]
    return entity_configs

async def _verify_action_outcome(
    deps: Any,
    domain: str,
    service: str,
    entity_id: str,
    service_data: dict[str, Any],
    response: Any,
) -> dict[str, Any]:
    """判决一次服务调用是否真的落到设备上（三态：True / False / None）。

    HA 对「实体离线 / 被跳过」同样返回 200：只看「没抛异常」会把离线设备记成成功。
    先按响应体校验；响应里没有目标实体时回读一次状态再判定（WS 回推通常 <100ms）。
    """
    verification = describe_service_verification(domain, service, entity_id, service_data, response)
    if verification["verified"] is not None or not verification.get("supported"):
        return verification
    await asyncio.sleep(HA_VERIFY_RETRY_DELAY_SECONDS)
    state = await deps.fetch_entity_state(entity_id)
    if not state:
        # 连状态都读不到：不能断定成功，也不能断定失败，如实标「未确认」。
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

def count_verified(results: list[dict[str, Any]], expected: bool | None) -> int:
    """统计「成功且校验结论为 expected」的条数。

    没有 ``verified`` 键的动作（notify / security）不参与三态统计，否则它们会被
    永远算进「未确认」，让「未确认数」失去意义。
    """
    count = 0
    for result in results:
        if not result.get("success") or "verified" not in result:
            continue
        if result.get("verified") is expected:
            count += 1
    return count

async def _execute_home_mode_action(deps: Any, action: dict[str, Any]) -> dict[str, Any]:
    """执行一条模式动作，并记录耗时（``durationMs``，供 trace 定位慢步骤）。"""
    started = time.monotonic()
    result = await _execute_home_mode_action_inner(deps, action)
    result["durationMs"] = round((time.monotonic() - started) * 1000)
    return result

async def _execute_home_mode_action_inner(deps: Any, action: dict[str, Any]) -> dict[str, Any]:
    kind = resolve_action_kind(action)
    ref = str(action.get("entity_id") or "").strip()
    if not ref:
        return {"entity_id": "unknown", "service": "unknown", "success": False, "error": "缺少目标"}

    try:
        if kind == "notify":
            message = str(
                (action.get("service_data") or {}).get("message") or action.get("entity_id") or "家庭模式已切换"
            )
            return build_notify_action_result(await deps.notify("info", message, "home-mode"))

        if kind == "security":
            return build_security_action_result(ref, await deps.set_security_mode(ref, "home-mode"))

        domain = action.get("domain") or action.get("entity_id", "").split(".")[0]
        service = action.get("service") or "turn_on"
        service_data = action.get("service_data") or {}
        # 运行时兜底：历史存量配置可能含非白名单服务（写时校验上线之前存的）。这类动作一律不下发，并如实记为失败 —— 静默放过等于「定时执行任意服务」。
        if not is_action_permitted(action):
            return {
                "entity_id": ref,
                "service": f"{domain}.{service}",
                "success": False,
                "error": "service_not_allowed",
            }
        response = await deps.call_service(domain, service, ref, service_data)
        verification = await _verify_action_outcome(deps, domain, service, ref, service_data, response)
        result: dict[str, Any] = {
            "entity_id": ref,
            "service": f"{domain}.{service}",
            # 只有「确认不一致」的设备才算失败；「未确认」保持 success=True 并单独计数，否则 transition / 状态回推延迟会把正常动作误判成失败并触发整组回滚。
            "success": verification["verified"] is not False,
            "verified": verification["verified"],
        }
        if verification["verified"] is False:
            result["error"] = f"设备状态未按预期变化（{verification.get('reason') or 'unknown'}）"
        elif verification["verified"] is None and verification.get("supported"):
            result["unverified"] = True
        return result
    except Exception as exc:
        return {
            "entity_id": ref,
            "service": f"{action.get('domain') or '?'}.{action.get('service') or '?'}",
            "success": False,
            "error": str(exc),
        }

async def _retry_failed_home_mode_actions(deps: Any, mode_name: str, run: _ActionRunState) -> list[dict[str, Any]]:
    """按配置次数串行重试失败动作（原地更新 run.results），返回重试成功的条目。"""
    retry_results: list[dict[str, Any]] = []
    if not run.failed_indices:
        return retry_results

    deps.warn(f"模式 {mode_name} 有 {len(run.failed_indices)} 个设备执行失败,开始重试...")
    apply_max_retries = int(deps.get_apply_max_retries() or 0)
    attempt = 0
    while attempt < apply_max_retries and run.failed_indices:
        deps.log(f"重试第 {attempt + 1}/{apply_max_retries} 次,共 {len(run.failed_indices)} 个设备")
        await asyncio.sleep(1)
        retry_batch = await asyncio.gather(
            *(_execute_home_mode_action(deps, run.configs[idx]) for idx in run.failed_indices)
        )
        still_failed: list[int] = []
        for position, original_idx in enumerate(run.failed_indices):
            result = retry_batch[position]
            run.results[original_idx] = result
            if result.get("success"):
                retry_results.append(result)
            else:
                still_failed.append(original_idx)
        run.failed_indices = still_failed
        attempt += 1
    return retry_results
