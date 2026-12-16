"""全局事件日志：JSONL 落盘、敏感信息遮盖、查询与自动清理。"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import sys
import threading
import time
from collections import deque
from collections.abc import AsyncGenerator, Callable, Generator, Iterable
from contextlib import ExitStack, asynccontextmanager, closing
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, BinaryIO
from uuid import uuid4

from .log_dictionary import (
    CATEGORY_NAMES,
    EVENT_TYPES,
    LEVEL_LABELS,
    PHASE_LABELS,
    event_identity,
)
from .log_dictionary import CONTEXT_LABELS as _CONTEXT_LABELS
from ...platform.core.http.diagnostics import event_hint
from ...platform.core.runtime.numbers import number_or_none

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

# 上下文键的中文标签：仅用于把诊断日志渲染成人能读的段落（api/global_logs 导出）。
# 与前端 global-log 查看器共用 log_dictionary 中的词表；这里仅追加旧版扩展字段。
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


_SECRET_PATTERNS = (
    re.compile(r'(?i)(["\']?(?:密码|激活码|配对码)["\']?\s*[:=：]\s*)(?:"[^"\r\n]*"|\'[^\'\r\n]*\'|[^\s,;，；}\r\n]+)'),
    re.compile("(?is)-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|$)"),
    re.compile(
        "(?im)([\"']?(?:cookie|set-cookie)[\"']?\\s*[:=]\\s*)(?:\"(?:\\\\.|[^\"\\\\\\r\\n])*\"|'(?:\\\\.|[^'\\\\\\r\\n])*'|[^\\r\\n]*)"
    ),
    re.compile(
        "(?ix)([\"']?(?:authorization|(?:access|session|recovery|refresh)[_-]?token|token|password(?:[_-]?confirmation)?|passwd|secret|(?:activation|pairing)[_-]?code|(?:api|private)[_-]?key|signed[_-]?lease)[\"']?\\s*[:=]\\s*)(?:\"(?:\\\\.|[^\"\\\\\\r\\n])*\"|'(?:\\\\.|[^'\\\\\\r\\n])*'|[^,;\\r\\n]+)"
    ),
    re.compile("(?i)(\\bBearer\\s+)[^\\s,;\"']+"),
    re.compile("(?i)(\\b(?:rtsps?|https?|wss?)://)[^/@\\s:]+:[^/@\\s]+@"),
    re.compile("(?i)\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b"),
    re.compile("\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b"),
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


#: 一次性业务票据：备份检查单路径与备份工作目录都带可重放的凭据。
#: 两个分支共用一个正则，`_mask_backup_ticket` 只在**读路径**（`_mask_event`）复用，
#: 保证「写时遮盖」与「读时兜底遮盖」用的是同一套规则，不会一边漏一边补。
_BACKUP_TICKET = re.compile(r"(/api/v1/backups/jobs/)[A-Za-z0-9_-]+|([/\\]backup-work[/\\])[0-9a-f]{32}")


def _mask_backup_ticket(text: str) -> str:
    """把备份检查单 / 备份工作目录里的票据换成 ``[inspection]``。"""
    return _BACKUP_TICKET.sub(lambda match: f"{match.group(1) or match.group(2)}[inspection]", text)

_LOCAL_PATH = re.compile(
    r"""(?P<quote>['"])(?P<quoted>(?:[A-Za-z]:[\\/]|/)[^'"\r\n]+)(?P=quote)"""
    r"""|(?<![\w/\\\]])(?P<local>(?:[A-Za-z]:[\\/]|/(?:Users|home|private|var|tmp|opt|app|data|mnt|volume\d*|srv|root|usr|workspace)/)[^\r\n"'<>;,()，；]*)"""
    r"""|(?<![\w/\\\]])(?P<bare>(?:[A-Za-z]:[\\/]|/)[^\s'"<>,;()]+)"""
)
_SOURCE_PATH = re.compile(r'(?:^|/)((?:backend/app|frontend/(?:static|modules))/[\w./-]+\.(?:py|m?js)(?::\d+){0,2})$')
_WEB_PATH = re.compile(r'^/(?:api|embed|display|habridge|bridge-static|3d-studio|assets|login|setup|pair|license|health)(?:/|$)')


def _local_path(match: re.Match[str]) -> str:
    path = (match.group("quoted") or match.group("local") or match.group("bare")).strip().replace("\\", "/")
    if _WEB_PATH.match(path) or path == "/":
        return match.group(0)
    source = _SOURCE_PATH.search(path)
    if source and ".." not in source.group(1):
        replacement = source.group(1)
    else:
        business = re.search(r"/(backup-work|logs|assets|exports|studio3d|modules/interaction3d)(?:/|$)", path)
        replacement = "[data]/" + business.group(1) if business else "[本机路径]"
    quote = match.group("quote") or ""
    return quote + replacement + quote


def _collect_event(events: dict[str, dict[str, Any]], event: Any) -> None:
    """按 id 去重合并（后写覆盖先写、保持插入顺序），并保留压缩前的请求采样历史。"""
    if not isinstance(event, dict) or not isinstance(event.get("timestamp"), str):
        return
    event_id = str(event.get("id") or uuid4())
    previous = events.pop(event_id, None)
    if previous is not None:
        context = event.get("context") if isinstance(event.get("context"), dict) else {}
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


def _safe_text(value: Any, *, limit: int) -> str:
    text = str(value or "").encode("utf-8", errors="replace").decode("utf-8", errors="replace").replace("\x00", "").strip()
    # 一次性的业务票据同样是凭据：备份检查单、备份工作目录都不该进日志。
    text = _mask_backup_ticket(text)
    text = re.sub("/embed/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])", "/embed/[session]", text)
    for pattern in _SECRET_PATTERNS:
        text = pattern.sub(lambda match: f"{match.group(1) if match.lastindex else ''}***", text)
    # 协议从 http/rtsp 扩到含 ws/wss：实时通道的地址同样带一次性凭据。
    text = re.sub(r'((?:https?|rtsps?|wss?)://[^\s?#\"\'<>]+)[?#][^\s\"\'<>]*', r"\1?***", text, flags=re.IGNORECASE)
    text = re.sub(r'(/[^\s?\"\'<>]*)\?[^\s\"\'<>]*', r"\1?***", text)
    text = re.sub(r'/api/hls/[^\s\"\'<>]*', "/api/hls/[stream]", text)
    text = re.sub(r'(?i)\b(?:https?|rtsps?|wss?)://[^/\s?#\"\'<>]+', "[服务地址]", text)
    if "/" in text or "\\" in text:
        text = _LOCAL_PATH.sub(_local_path, text)
    if len(text) > limit >= 512 and "\n" in text:
        marker = "\n…【堆栈已截断，保留首尾】…\n"
        head = (limit - len(marker)) // 3
        return text[:head] + marker + text[-(limit - len(marker) - head) :]
    return text[:limit]

def safe_context(value: dict[str, Any] | None) -> dict[str, Any]:
    result = {}
    # 先落到局部变量再迭代：Cython 3.3.0 会在 `(value or {}).items()` 这种
    # 「带 `dict[...] | None` 注解的参数 + or 兜底 + 直接 .items()」的组合上崩在
    # AnalyseExpressionsTransform（SimpleCallNode.args 为 None），构建期直接失败。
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
        result[key] = _safe_text(item, limit=256 if key != "userAgent" else 384)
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
        "source": _safe_text(source, limit=64) or "系统后台",
        "category": _safe_text(category, limit=64) or "系统",
        "message": _safe_text(message, limit=1000) or "未提供说明",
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
        event["details"] = _safe_text(details, limit=8000)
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
            event[key] = _safe_text(event[key], limit=limit)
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

class GlobalLogStore:
    """存储在持久化数据目录中的 JSONL 事件日志。"""

    #: 延迟写入队列容量。满即丢弃并计数：热路径（中间件、长连接）宁可少一条诊断，
    #: 也不能把事件循环卡在写盘上。
    DEFERRED_CAPACITY = 200

    def __init__(self, data_dir: Path, *, retention_days: int = 7, max_bytes: int = 5242880) -> None:
        self.directory = Path(data_dir) / "logs"
        self.path = self.directory / "global-events.jsonl"
        self.retention_days = max(1, int(retention_days))
        self.max_bytes = max(65536, int(max_bytes))
        self._lock = threading.RLock()
        #: 后台落盘线程唤醒事件：append() 只入内存队列并置位，绝不在调用线程（通常是
        #: 事件循环）里做 open/write/fsync。旧实现每条日志同步写盘，一个请求路径上的
        #: 多条日志会直接叠加成事件循环的阻塞时间。
        self._wake = threading.Event()
        #: 落盘尝试计数 + 条件变量：flush() 用它等待「至少尝试过一次落盘」。
        self._flush_attempts = 0
        self._idle = threading.Condition()
        self._closed = False
        self._last_pruned_at = None
        self._recent_events = {}
        self._pending = deque(maxlen=2000)
        #: 延迟写入队列（只在 ``deferred_writes()`` 作用域内非空）。热路径把「写一条
        #: 诊断」变成 ``put_nowait``，真正的落盘由单个 asyncio 任务顺序完成。
        self._deferred: asyncio.Queue[Any] | None = None
        #: 延迟队列满时的丢弃计数（与 ``_dropped_events`` 一起报进 ``storage_status``）。
        self._deferred_dropped = 0
        #: ``clear()`` 的代数：延迟队列里取号时的代际与当前不一致，说明这条事件是在
        #: 「日志已被清空」之前入队的，必须丢弃 —— 否则清空后旧事件又冒出来。
        self._clear_generation = 0
        #: ``(mtime_ns, size) → 解析后的文件事件``：轮询读时避免每次重解析整个 JSONL。
        self._parsed_cache: tuple[tuple[int, int], list[dict[str, Any]]] | None = None
        self._write_failures = 0
        self._dropped_events = 0
        self._last_error = None
        self._last_warning_at = None
        self._tail_checked = False
        try:
            self._prepare_directory()
        except OSError as error:
            self._io_failure(error)
        self._writer = threading.Thread(target=self._writer_loop, name="global-log-writer", daemon=True)
        self._writer.start()

    #: 写盘失败后的重试间隔（秒）：内存队列里的事件在下次 append 前不会丢。
    _WRITE_RETRY_SECONDS = 5.0

    def _writer_loop(self) -> None:
        """单写线程按序落盘；顺序由「单线程 + 同一把锁」保证。"""
        retry_wait: float | None = None
        while True:
            self._wake.wait(retry_wait)
            self._wake.clear()
            with self._lock:
                pending = bool(self._pending)
                if pending:
                    self._flush_pending()
                    self._flush_attempts += 1
                    pending = bool(self._pending)
                closed = self._closed
            with self._idle:
                self._idle.notify_all()
            if closed:
                return
            # 失败时定时重试；成功后阻塞到下一次 append 置位唤醒。
            retry_wait = self._WRITE_RETRY_SECONDS if pending else None

    def flush(self, timeout: float | None = 5.0) -> None:
        """阻塞等待待写队列落盘（供停机 / 测试；不在事件循环内调用）。"""
        with self._lock:
            target = self._flush_attempts + 1
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._idle:
            self._wake.set()
            while True:
                with self._lock:
                    if not self._pending or self._flush_attempts >= target:
                        return
                if deadline is None:
                    self._idle.wait(0.05)
                    continue
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return
                self._idle.wait(remaining)

    def close(self, timeout: float | None = 5.0) -> None:
        """停机：最后一次落盘后结束写线程（幂等）。"""
        with self._idle:
            self._closed = True
            self._wake.set()
        writer = getattr(self, "_writer", None)
        if writer is not None and writer.is_alive() and threading.current_thread() is not writer:
            writer.join(timeout)

    def _prepare_directory(self) -> None:
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.directory, 0o700)
        if self.path.exists():
            os.chmod(self.path, 0o600)

    def _io_failure(self, error: OSError) -> None:
        self._tail_checked = False
        self._write_failures += 1
        self._last_error = _safe_text(error, limit=500)
        now = _utc_now()
        if self._last_warning_at is None or now - self._last_warning_at >= timedelta(seconds=30):
            _storage_diagnostic(f"全局日志存储不可用，暂存最近 2000 条事件：{self._last_error}")
            self._last_warning_at = now

    def storage_status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "healthy": self._last_error is None,
                "retentionDays": self.retention_days,
                "maxBytes": self.max_bytes,
                "writeFailures": self._write_failures,
                "pendingEvents": len(self._pending),
                # 两处丢弃都要算上：内存队列满了丢的、延迟队列满了丢的，对用户是同一件事。
                "droppedEvents": self._dropped_events + self._deferred_dropped,
                "lastError": self._last_error,
            }

    @asynccontextmanager
    async def deferred_writes(self) -> AsyncGenerator[None]:
        """在整个 lifespan 内提供一个「尽力而为」的诊断写入口。

        热路径（中间件摘要、长连接状态、慢请求提示）不该在事件循环里等写盘锁：
        ``append_deferred`` 只做 ``put_nowait``，真正的 ``append`` 由这里的单个任务顺序
        执行。退出时先 ``queue.join()`` 把队列排空，再取消任务 —— 停机那几条日志不能丢。
        """
        queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=self.DEFERRED_CAPACITY)
        self._deferred = queue
        writer = asyncio.create_task(self._write_deferred(queue), name="global-log-writer")
        try:
            yield None
        finally:
            self._deferred = None
            await queue.join()
            writer.cancel()
            await asyncio.gather(writer, return_exceptions=True)

    async def _write_deferred(self, queue: asyncio.Queue[Any]) -> None:
        """延迟队列的唯一消费者：逐条转换成一次普通写入。"""
        while True:
            args, context, generation = await queue.get()
            try:
                await self.append_async(*args, context=context, _generation=generation)
            except Exception as error:
                self._deferred_dropped += 1
                _storage_diagnostic(f"后台诊断事件写入失败：{_safe_text(error, limit=500)}")
            finally:
                queue.task_done()

    def append_deferred(
        self,
        level: str,
        source: str,
        category: str,
        message: str,
        *,
        context: dict[str, Any] | None = None,
    ) -> None:
        """非阻塞写一条诊断：入队即返回，队列满时丢弃并计数。

        不能在 worker 线程里调用（``asyncio.Queue`` 不是线程安全的）；需要跨线程的路径
        继续用 ``append`` / ``append_async``。
        """
        queue = self._deferred
        if queue is None:
            return
        try:
            queue.put_nowait(
                (
                    (level, source, category, message),
                    {**event_context.get({}), **(context or {})},
                    self._clear_generation,
                )
            )
        except asyncio.QueueFull:
            self._deferred_dropped += 1

    def _merge_recent_event(self, signature: str, event: dict[str, Any], now: datetime) -> None:
        """5 秒内的同签名事件合并计数（保留首条 id / 时间戳），并顺带裁剪缓存。"""
        recent = self._recent_events.get(signature)
        if recent and (now - recent[0]) < timedelta(seconds=5):
            event["id"] = recent[1]["id"]
            event["timestamp"] = recent[1]["timestamp"]
            event["repeatCount"] = recent[1].get("repeatCount", 1) + 1
            event["lastTimestamp"] = now.isoformat()
            _accumulate_aggregates(event, recent[1])
            if event.get("clientTimestamp"):
                event["lastClientTimestamp"] = event["clientTimestamp"]
                event["clientTimestamp"] = recent[1].get("clientTimestamp", event["clientTimestamp"])
        self._recent_events[signature] = (now, event.copy())
        if len(self._recent_events) > 1000:
            cutoff = now - timedelta(seconds=5)
            self._recent_events = {key: value for key, value in self._recent_events.items() if value[0] >= cutoff}
            while len(self._recent_events) > 1000:
                self._recent_events.pop(next(iter(self._recent_events)))

    def _needs_separator_line(self) -> bool:
        """尾部若不是换行，落盘前得先补一个换行，避免两条 JSON 粘成一行。"""
        if self._tail_checked or not self.path.exists() or not self.path.stat().st_size:
            return False
        with self.path.open("rb") as source_file:
            source_file.seek(-1, os.SEEK_END)
            return source_file.read(1) != b"\n"

    def _flush_pending(self) -> None:
        """把待写队列原子落盘；失败时降级为内存暂存并记录 IO 故障。"""
        try:
            self._prepare_directory()
            separate_partial_line = self._needs_separator_line()
            descriptor = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            with os.fdopen(descriptor, "ab") as output:
                if separate_partial_line:
                    output.write(b"\n")
                # 编码规则与 prune 共用 `_encode_event`：两处各写一份 JSON 参数，
                # 迟早出现「全量重写后的行比追加的短/长」这类不可解释的字节差。
                output.writelines(_encode_event(pending) for pending in self._pending)
                output.flush()
            self._pending.clear()
            self._tail_checked = True
            was_unavailable = self._last_error is not None
            self._last_error = None
            self._prune_if_needed()
            if was_unavailable:
                _storage_diagnostic(f"全局日志存储已恢复，已补写缓存事件；累计未能保留 {self._dropped_events} 条")
        except OSError as error:
            self._io_failure(error)

    def append(
        self,
        level: str,
        source: str,
        category: str,
        message: str,
        *,
        context: dict[str, Any] | None = None,
        details: str | None = None,
        client_timestamp: str | None = None,
        correlate: bool = False,
        _generation: int | None = None,
    ) -> dict[str, Any]:
        event, metadata = _build_log_event(level, source, category, message, context, details, client_timestamp)

        with self._lock:
            # 清空之前入队的延迟事件在这里被挡掉：否则「清空日志」之后旧事件会再冒出来。
            if _generation is not None and _generation != self._clear_generation:
                return {}
            signature = _event_signature(event, metadata)
            now = _utc_now()
            self._merge_recent_event(signature, event, now)
            if correlate:
                # 同一条故障的多条记录用这条事件的 id 串起来；签名在它之前算好，
                # 否则每条都带唯一 correlationId，合并计数与关联查询同时失效。
                metadata["correlationId"] = event["id"]
                # 空上下文时 `_build_log_event` 不会挂 `context`，这里要补上，
                # 否则 correlationId 只写进一个没人引用的局部字典。
                event["context"] = metadata
            if len(self._pending) == self._pending.maxlen:
                self._dropped_events += 1
            self._pending.append(event)
            # 只置位唤醒写线程：查询路径（list_events）会合并 pending，立即可见。
            self._wake.set()
        return event

    async def append_async(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        """在事件循环里安全地写一条日志（把同步写入搬到线程池）。

        - 用 ``asyncio.to_thread`` 而不是 ``run_in_executor``：前者会把当前
          ``contextvars``（``event_context`` 里的请求 id / 会话）复制进线程，日志的关联
          字段才不会丢；
        - 不 ``create_task``：写入已经开始就让它写完（它持有锁）。取消一个正持锁的任务会
          留下「锁没人释放」，而下一次写入会永久等下去。
        - 形参透传：``append`` 的签名演进（``correlate`` / ``_generation``）不必在这里
          再抄一遍，抄漏一个关键字就会出现「延迟写入丢关联字段」。
        """
        return await asyncio.to_thread(self.append, *args, **kwargs)

    def list_events(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = 500,
        offset: int = 0,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        related: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """取一页事件（最新在前）；给调用方只需要列表、不需要总数的场景。"""
        items, _total, _categories = self._scan_events(
            level=level,
            category=category,
            search=search,
            limit=limit,
            offset=offset,
            count_all=False,
            related=related,
            predicate=predicate,
            request_id=request_id,
        )
        return items

    def event_page(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = 500,
        offset: int = 0,
        related: Callable[[dict[str, Any]], bool] | None = None,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
    ) -> tuple[list[dict[str, Any]], int, list[str]]:
        """日志页需要的那一页：命中总数、分类清单与当前页一起给出。

        与 ``list_events_with_categories`` 不同：``total`` 是**过滤后**的命中数，
        不再靠先取全量再 ``len``；分类清单也只统计保留期内的事件。
        """
        return self._scan_events(
            level=level,
            category=category,
            search=search,
            limit=limit,
            offset=offset,
            count_all=True,
            related=related,
            predicate=predicate,
            request_id=request_id,
        )

    def _scan_events(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        count_all: bool = False,
        related: Callable[[dict[str, Any]], bool] | None = None,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
    ) -> tuple[list[dict[str, Any]], int, list[str]]:
        search_key = _safe_text(search, limit=128).casefold() if search else ""
        if limit is not None:
            limit = max(1, min(int(limit), 2000))
        result: list[dict[str, Any]] = []
        total = 0
        categories: set[str] = set()
        cutoff = _utc_now() - timedelta(days=self.retention_days)
        lookup = search if search and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", search) else None
        with closing(self._newest_events()) as events:
            for event in _request_view(events, request_id or lookup, searching=not request_id):
                try:
                    timestamp = datetime.fromisoformat(str(event.get("lastTimestamp") or event["timestamp"]))
                except (TypeError, ValueError, KeyError):  # fmt: skip
                    continue
                if timestamp.tzinfo is None:
                    timestamp = timestamp.replace(tzinfo=UTC)
                if timestamp < cutoff:
                    continue
                canonical_source, canonical_category, kind = event_identity(event)
                if not isinstance(event.get("context"), dict):
                    event.pop("context", None)
                event.update(source=canonical_source, category=canonical_category, eventType=kind)
                if count_all:
                    categories.add(canonical_category)
                if level and event.get("level") != level:
                    continue
                if category and canonical_category != CATEGORY_NAMES.get(category, category):
                    continue
                if related is not None and not related(event):
                    continue
                if predicate is not None and not predicate(event):
                    continue
                if search_key:
                    # 搜索与输出必须看同一份文本：先在遮盖后的副本上匹配，再原样返回它。
                    event = _mask_event(event)
                    haystack = (
                        " ".join(
                            str(event.get(key) or "")
                            for key in ("id", "source", "category", "message", "context", "details")
                        )
                        + " "
                        + format_log_context(event.get("context") or {})
                        + " "
                        + EVENT_TYPES.get(kind, "")
                        + " "
                        + LEVEL_LABELS.get(event.get("level"), "")
                    )
                    haystack = haystack.casefold()
                    if search_key not in haystack:
                        continue
                total += 1
                if total > offset and (limit is None or len(result) < limit):
                    result.append(event if search_key else _mask_event(event))
                if count_all:
                    continue
                if limit is None:
                    continue
                if len(result) >= limit:
                    break
        return result, total, sorted(categories)

    def _newest_events(self) -> Generator[tuple[bool, dict[str, Any]]]:
        """从文件尾按 64 KB 块反向产出 ``(是否同 id 最新, 事件)``（最新在前）。

        重复 id 的旧行不丢弃而是以 ``newest=False`` 产出：日志页默认只显示最新一条，
        但按 requestId 过滤时要从这些旧行里重建本次请求的真实发生时间与耗时。
        """
        seen: set[str] = set()

        def unique(event: Any) -> bool:
            if not (isinstance(event, dict) and isinstance(event.get("timestamp"), str)):
                return False
            identity = str(event.get("id") or "")
            if not identity:
                return True
            if identity in seen:
                return False
            seen.add(identity)
            return True

        with ExitStack() as files:
            source: BinaryIO | None = None
            with self._lock:
                pending = tuple(self._pending)
                position = 0
                try:
                    source = files.enter_context(self.path.open("rb"))
                    position = source.seek(0, os.SEEK_END)
                except FileNotFoundError:
                    # 首次启动还没有文件：只有内存里的事件。
                    pass
                except OSError as error:
                    self._io_failure(error)
            for event in reversed(pending):
                if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                    yield unique(event), event.copy()
            if source is None:
                return
            first_line = b""
            try:
                while position:
                    size = min(position, 65536)
                    position -= size
                    source.seek(position)
                    lines = (source.read(size) + first_line).split(b"\n")
                    first_line = lines.pop(0) if position else b""
                    for line in reversed(lines):
                        try:
                            event = json.loads(line, parse_constant=lambda _value: None)
                        except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                            continue
                        if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                            yield unique(event), event.copy()
            except OSError as error:
                with self._lock:
                    self._io_failure(error)

    def clear(self) -> None:
        with self._lock:
            self._write_events([])
            # 代数 +1：延迟队列里取号更早的事件在 ``append`` 里被丢弃。
            self._clear_generation += 1
            self._recent_events.clear()
            self._pending.clear()
            self._parsed_cache = None

    def _read_events(self, *, strict: bool = False) -> list[dict[str, Any]]:
        """读取全部事件（按 id 去重、保持写入顺序）。

        文件解析结果按 ``(mtime_ns, size)`` 缓存：``/logs`` 页面会持续轮询，而每次
        都重解析整个 JSONL（实测 4.8 MB / 1.1 万行 ≈ 40 ms，且一直持着写线程要用的锁）
        属于纯浪费。文件只在 flush 时被追加，mtime/size 变化即失效。
        """
        events: dict[str, dict[str, Any]] = {}
        stamp = self._file_stamp(strict)
        cached = self._parsed_cache
        file_events = cached[1] if cached is not None and stamp is not None and cached[0] == stamp else None
        if file_events is None:
            file_events = self._parse_file(strict)
            if stamp is not None:
                # 只缓存成功读到的结果；IO 失败时不缓存，下次仍会重试。
                self._parsed_cache = (stamp, file_events)
        for event in file_events:
            _collect_event(events, event)
        for event in self._pending:
            _collect_event(events, event)
        return list(events.values())

    def _file_stamp(self, strict: bool) -> tuple[int, int] | None:
        """文件指纹 ``(mtime_ns, size)``；读不到时返回 ``None``（不参与缓存）。"""
        try:
            stat = self.path.stat()
        except OSError as error:
            # 文件还没创建（首启动）→ 正常，静默跳过缓存；其它 IO 故障留一行诊断，
            # 否则「日志页永远空白」会没有任何线索。两种情况都不缓存，下次仍会重试。
            if strict:
                raise
            if not isinstance(error, FileNotFoundError):
                _storage_diagnostic(f"读取全局日志文件状态失败（跳过解析缓存）：{error}")
            return None
        return (stat.st_mtime_ns, stat.st_size)

    def _parse_file(self, strict: bool) -> list[dict[str, Any]]:
        """逐行解析 JSONL；坏行跳过（半行写入 / 历史坏数据不该让整页 500）。"""
        parsed: list[dict[str, Any]] = []
        try:
            with self.path.open("rb") as source:
                for line in source:
                    try:
                        parsed.append(json.loads(line))
                    except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                        continue
        except FileNotFoundError:
            if strict:
                raise
        except OSError as error:
            if strict:
                raise
            self._io_failure(error)
        return parsed

    def _write_events(self, lines: Iterable[bytes]) -> None:
        """原子重写整份日志：``lines`` 是已经编码好的 JSONL 行（按写入顺序）。"""
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = self.path.with_suffix(".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_TRUNC | os.O_CREAT, 0o600)
        with os.fdopen(descriptor, "wb") as output:
            output.writelines(lines)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, self.path)
        os.chmod(self.path, 0o600)

    def _prune_if_needed(self) -> None:
        """按保留期与容量裁剪；超限时一次砍到 3/4，避免每写一条都触发全量重写。

        旧实现按 ``max_bytes`` 卡线：一旦超过就每条日志重写一次整份文件，
        容量贴着上限时正好是最卡的区间（修的就是这个）。
        """
        now = _utc_now()
        oversized = self.path.exists() and self.path.stat().st_size > self.max_bytes
        if not oversized and self._last_pruned_at and now - self._last_pruned_at < timedelta(minutes=5):
            return
        cutoff = now - timedelta(days=self.retention_days)
        retained: list[dict[str, Any]] = []
        lines: list[bytes] = []
        retained_bytes = 0
        # 留 25% 余量：下次超限要等新写入再攒够 1/4 容量，而不是立刻又触发一次重写。
        low_water = self.max_bytes * 3 // 4
        events = self._read_events(strict=True)
        for event in reversed(events):
            try:
                timestamp = datetime.fromisoformat(str(event.get("lastTimestamp") or event.get("timestamp")))
                if timestamp.tzinfo is None:
                    timestamp = timestamp.replace(tzinfo=UTC)
                if timestamp < cutoff:
                    continue
            except (TypeError, ValueError):  # fmt: skip
                continue
            if oversized:
                line = _encode_event(event)
                if lines and retained_bytes + len(line) > low_water:
                    break
                retained_bytes += len(line)
                lines.append(line)
            else:
                retained.append(event)
        if oversized:
            self._write_events(reversed(lines))
        elif len(retained) != len(events):
            # 只有真的删掉了过期事件才重写：单纯超时不该造成一次全量落盘。
            self._write_events(map(_encode_event, reversed(retained)))
        self._parsed_cache = None
        self._last_pruned_at = now
