"""全局日志事件整形与查询视图：上下文脱敏、事件构造、签名聚合与按请求回溯。

从 ``global_log`` 拆出，保持纯函数与常量；``GlobalLogStore`` 负责 JSONL 持久化 / 索引 / 清理，
这里负责「一条事件长什么样」与「读取后如何按请求分组」。
"""

from __future__ import annotations

import json
import math
import sys
from collections.abc import Iterable
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from .log_dictionary import CONTEXT_LABELS as _CONTEXT_LABELS
from .log_dictionary import (
    PHASE_LABELS,
    event_identity,
)
from ...platform.http.diagnostics import event_hint
from ...platform.runtime.log_redaction import safe_text
from ...platform.runtime.numbers import number_or_none

event_context: ContextVar[dict[str, Any]] = ContextVar("global_log_context")

CONTEXT_KEYS = frozenset(
    {
        "code",
        "line",
        "page",
        "path",
        "actor",
        "phase",
        "column",
        "method",
        "status",
        "service",
        "entityId",
        "projectId",
        "requestId",
        "userAgent",
        "durationMs",
        "componentId",
        # 请求关联、对象名、模型/事件类型、性能与存储状态。
        "hint",
        "reason",
        "reasonCode",
        "secFetchSitePresent",
        "backendScheme",
        "host",
        "origin",
        "referer",
        "peer",
        "hours",
        "revision",
        "previousRevision",
        "eventType",
        "operation",
        "modelType",
        "appVersion",
        "frontendRevision",
        "clientFrontendRevision",
        "entityName",
        "projectName",
        "componentName",
        "componentIds",
        "pairingId",
        "displayId",
        "displayName",
        "bindingId",
        "bindingFloorId",
        "bindingModelId",
        "connectionName",
        "connectionRevision",
        "correlationId",
        "requestIds",
        "firstRequestId",
        "lastRequestId",
        "pageSessionId",
        "droppedEvents",
        "durationMinMs",
        "durationMaxMs",
        "parameterFields",
        "persistenceState",
        "retryAfterSeconds",
        # 控件操作的状态来源（本地下发 / 实时状态同步）。
        "state_source",
        # 授权事件的中文原因与稳定诊断代码。
        "chinese_reason",
        "diagnostic_code",
        "attemptCount",
        "stage",
        "configurationPath",
        "validationOmitted",
        "validationRule",
        "upstreamStatus",
        "exceptionType",
        "errno",
        "causeReason",
        "causeLocation",
        "requestEvidence",
        "requestTimestamp",
    }
)

#: 参与「同一条故障」判定的键要排除这些**每次请求都变**的字段，否则关联永远合不到一起。
SIGNATURE_EXCLUDED_KEYS = frozenset(
    {
        "requestId",
        "requestIds",
        "correlationId",
        "firstRequestId",
        "lastRequestId",
        "pageSessionId",
        "droppedEvents",
        "durationMs",
        "durationMinMs",
        "durationMaxMs",
        "retryAfterSeconds",
        "status",
    }
)

#: 合并计数时保留的近期请求编号条数。
RECENT_REQUEST_IDS = 6

# 上下文键的中文标签：仅用于把诊断日志渲染成人能读的段落（api/global_logs 导出）。与前端 global-log 查看器共用 log_dictionary 中的词表；这里仅追加旧版扩展字段。
CONTEXT_LABELS = {
    **_CONTEXT_LABELS,
    "state_source": "状态来源",
    "chinese_reason": "中文原因",
    "diagnostic_code": "诊断代码",
}


def format_log_context(context: dict[str, Any]) -> str:
    """把日志上下文渲染成中文标签文本（查看器与导出共用同一份词表）。"""
    lines: list[str] = []
    if not isinstance(context, dict):
        return ""
    for key, value in context.items():
        if key == "reason" and context.get("eventType") not in {None, "运行故障"}:
            label = "说明"
        else:
            label = CONTEXT_LABELS.get(key, "其他信息")
        if key == "phase":
            value = PHASE_LABELS.get(value, "其他阶段") if isinstance(value, str) else "其他阶段"
        lines.append(f"{label}：{value}")
    return "\n".join(lines)


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _collect_event(events: dict[str, dict[str, Any]], event: Any) -> None:
    """按 id 去重合并（后写覆盖先写、保持插入顺序），并保留压缩前的请求采样历史。"""
    if not isinstance(event, dict) or not isinstance(event.get("timestamp"), str):
        return
    event_id = str(event.get("id") or uuid4())
    previous = events.pop(event_id, None)
    if previous is not None:
        _ctx_val = event.get("context")
        context: dict[str, Any] = _ctx_val if isinstance(_ctx_val, dict) else {}
        current_rid = context.get("requestId") if isinstance(context.get("requestId"), str) else ""
        samples: dict[str, list[Any]] = {}
        for rid, duration, when in _occurrences(previous):
            if not rid or len(rid) > 128 or rid == current_rid:
                continue
            samples.setdefault(rid, [rid, duration, when])
        if samples:
            event = {**event, "requestHistory": list(samples.values())}
    events[event_id] = event

def _storage_diagnostic(message: str) -> None:
    try:
        sys.stderr.write(f"{_utc_now().isoformat()} {message}\n")
        sys.stderr.flush()
    except OSError:
        pass


def safe_context(value: dict[str, Any] | None) -> dict[str, Any]:
    result = {}
    # 先落到局部变量再迭代：Cython 3.3.0 会在 `(value or {}).items()` 这种「带 `dict[...] | None` 注解的参数 + or 兜底 + 直接 .items()」的组合上崩在AnalyseExpressionsTransform（SimpleCallNode.args 为 None），构建期直接失败。
    source = value or {}
    for key, item in source.items():
        if key not in CONTEXT_KEYS or item is None:
            continue
        if isinstance(item, (int, float, bool)):
            if isinstance(item, float) and not math.isfinite(item):
                continue
            result[key] = item
            continue
        if not isinstance(item, str):
            continue
        if key in {"page", "path"}:
            item = item.split("?", 1)[0].split("#", 1)[0]
        result[key] = safe_text(item, limit=256 if key != "userAgent" else 384)
    return result


def _build_log_event(
    level: str,
    source: str,
    category: str,
    message: str,
    context: dict[str, Any] | None,
    details: str | None,
    client_timestamp: str | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """构造一条规范化的日志事件，并返回其（用于去重的）上下文副本。"""
    normalized_level = level if level in {"info", "error", "success", "warning"} else "info"
    if "Traceback (most recent call last)" in message:
        summary, _, stack = message.partition("Traceback (most recent call last)")
        details = details or ("Traceback (most recent call last)" + stack)
        message = summary.strip() or "后台操作异常，请查看技术详情。"
    event = {
        "id": str(uuid4()),
        "timestamp": _utc_now().isoformat(),
        "level": normalized_level,
        "source": safe_text(source, limit=64) or "系统后台",
        "category": safe_text(category, limit=64) or "系统",
        "message": safe_text(message, limit=1000) or "未提供说明",
        "repeatCount": 1,
    }
    metadata = safe_context({**event_context.get({}), **(context or {})})
    event["context"] = metadata
    event["source"], event["category"], event["eventType"] = event_identity(event)
    if normalized_level in {"error", "warning"} and not metadata.get("hint"):
        metadata["hint"] = event_hint(event["category"])
    if metadata:
        event["context"] = metadata
    if details:
        event["details"] = safe_text(details, limit=8000)
    if client_timestamp:
        try:
            event["clientTimestamp"] = datetime.fromisoformat(client_timestamp).isoformat()
        except (ValueError, TypeError):  # fmt: skip
            pass
    return event, metadata


def signature_context(metadata: dict[str, Any]) -> dict[str, Any]:
    """用于「同一条故障」判定的上下文副本（剔除每次请求都变的字段）。"""
    return {key: value for key, value in metadata.items() if key not in SIGNATURE_EXCLUDED_KEYS}


def _event_signature(event: dict[str, Any], metadata: dict[str, Any]) -> str:
    """事件去重签名：同级别 / 来源 / 分类 / 正文 / 稳定上下文 / 明细视为同一条。

    `metadata` 里剔除 ``SIGNATURE_EXCLUDED_KEYS`` 后才参与签名 —— 否则带 ``requestId`` 的
    两条记录永远签不上，前端「关联日志」也就永远只能看到一条。
    """
    return json.dumps(
        [
            event["level"],
            event["source"],
            event["category"],
            event["message"],
            signature_context(metadata),
            event.get("details"),
        ],
        ensure_ascii=False,
        sort_keys=True,
    )


def _accumulate_request_ids(context: dict[str, Any], previous: dict[str, Any]) -> None:
    """把「首次 / 最近 / 近期」请求编号累积到合并后的事件上。"""
    request_id = str(context.get("requestId") or "")
    first = previous.get("firstRequestId") or previous.get("requestId") or request_id
    recent = [str(item) for item in (previous.get("requestIds") or []) if item]
    if request_id:
        recent = [request_id, *[item for item in recent if item != request_id]][:RECENT_REQUEST_IDS]
    if first:
        context["firstRequestId"] = first
    if request_id:
        context["lastRequestId"] = request_id
    if recent:
        context["requestIds"] = recent


def _accumulate_durations(context: dict[str, Any], previous: dict[str, Any]) -> None:
    """耗时区间：合并后保留最短 / 最长，而不是只留最后一条。"""
    current = number_or_none(context.get("durationMs"))
    if current is None:
        return
    candidates = [current, number_or_none(previous.get("durationMinMs")), number_or_none(previous.get("durationMaxMs"))]
    numbers = [value for value in candidates if value is not None]
    context["durationMinMs"] = round(min(numbers), 1)
    context["durationMaxMs"] = round(max(numbers), 1)


def _accumulate_aggregates(event: dict[str, Any], previous: dict[str, Any]) -> None:
    """合并重复事件时补齐聚合字段（关联编号与耗时区间）。"""
    context = dict(event.get("context") or {})
    previous_context = previous.get("context") or {}
    _accumulate_request_ids(context, previous_context)
    _accumulate_durations(context, previous_context)
    if context:
        event["context"] = context


def _encode_event(event: dict[str, Any]) -> bytes:
    return (json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def _mask_event(stored: dict[str, Any]) -> dict[str, Any]:
    """读路径的兜底遮盖：旧版本写下的记录可能还没做过票据遮盖。

    只保留公开字段（抛掉压缩索引 ``requestHistory``），所有文本再过一遍当前脱敏规则。
    """
    fields = frozenset(
        {
            "id",
            "level",
            "source",
            "category",
            "eventType",
            "timestamp",
            "repeatCount",
            "lastTimestamp",
            "clientTimestamp",
            "lastClientTimestamp",
            "message",
            "details",
            "context",
        }
    )
    event = {key: value for key, value in stored.items() if key in fields}
    for key, limit in (("message", 1000), ("details", 8000), ("source", 64), ("category", 64)):
        if isinstance(event.get(key), str):
            event[key] = safe_text(event[key], limit=limit)
    if isinstance(event.get("context"), dict):
        context = safe_context(event["context"])
        if "peer" in context:
            context["peer"] = "***"
        event["context"] = context
    else:
        event.pop("context", None)
    event["source"], event["category"], event["eventType"] = event_identity(event)
    if event["category"] == "窗帘位置记忆" and event.get("context"):
        code = str(event["context"].get("code") or "")
        if code.endswith("_RECOVERED"):
            event["context"]["eventType"] = "故障恢复"
        elif code.endswith("_FAILED"):
            event["context"]["eventType"] = "运行故障"
    if event.get("message") == "Home Assistant 连接配置已删除" and event.get("context"):
        event["context"].update(eventType="操作记录")
        event["context"].pop("hint", None)
    return event

_HISTORY_LIMIT = 64


def request_sample_matches(context: dict[str, Any], request_id: str) -> bool:
    if request_id in (
        context.get("requestId"),
        context.get("firstRequestId"),
        context.get("lastRequestId"),
    ):
        return True
    recent = context.get("requestIds")
    if isinstance(recent, (list, tuple, set)):
        return request_id in recent
    return request_id in str(recent or "").split(",")


def _occurrences(event: dict[str, Any]):
    """实盘 JSONL 每次出现本身就是一条快照；只有压缩才需要有限的历史索引。

    此索引永远不序列化给查看器与导出。
    """
    context = event.get("context")
    if (
        isinstance(context, dict)
        and isinstance(context.get("requestId"), str)
        and context.get("requestId")
    ):
        yield (
            context["requestId"],
            context.get("durationMs"),
            event.get("lastTimestamp") or event["timestamp"],
        )
    history = event.get("requestHistory")
    if isinstance(history, list):
        for row in history[:_HISTORY_LIMIT]:
            if not isinstance(row, list) or len(row) != 3:
                continue
            if not isinstance(row[0], str):
                continue
            if row[1] is not None and type(row[1]) not in (int, float):
                continue
            if not isinstance(row[2], str):
                continue
            yield row[0], row[1], row[2]


def _request_view(events: Iterable[tuple[bool, dict[str, Any]]], request_id: str | None, *, searching: bool = False):
    if not request_id:
        for newest, event in events:
            if newest:
                yield event
        return
    groups: dict[str, dict[str, Any]] = {}
    matches: dict[str, tuple[Any, str]] = {}
    for _newest, event in events:
        identity = str(event.get("id") or uuid4())
        groups.setdefault(identity, event)
        if identity in matches:
            continue
        for rid, duration, when in _occurrences(event):
            if rid == request_id:
                matches[identity] = (duration, when)
    for identity, event in groups.items():
        context = event.get("context")
        if isinstance(context, dict) and context.get("requestId") == request_id:
            yield event
            continue
        context = context.copy() if isinstance(context, dict) else {}
        if identity in matches:
            duration, when = matches[identity]
            context.update(
                requestId=request_id,
                durationMs=duration,
                requestTimestamp=when,
                requestEvidence="次数与首末时间为组统计。",
            )
        elif request_sample_matches(context, request_id):
            context.update(requestId=request_id, requestEvidence="仅保留组内编号，本次耗时与时间缺失。")
            context.pop("durationMs", None)
        elif searching:
            yield event
            continue
        else:
            context.pop("requestId", None)
            context.pop("durationMs", None)
            context["requestEvidence"] = "同组线索，所选请求的单次证据缺失。"
        yield {**event, "context": context}
