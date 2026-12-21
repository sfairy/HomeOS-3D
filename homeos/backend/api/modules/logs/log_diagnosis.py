"""可分享的故障诊断摘要：不复制整条事件或异常正文。"""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from typing import Any

from .log_dictionary import PHASE_LABELS, is_abnormal
from ...platform.runtime.log_redaction import safe_text

_FRAME = re.compile(r'\b((?:(?:backend|app)/api|frontend/(?:static|modules))/[\w./-]+\.(?:py|m?js))(?::|", line )(\d+)')
_SCRIPT = re.compile(r"/bridge-static/([\w./-]+\.m?js)(?::(\d+)(?::\d+)?)?")
_JS_ERROR = re.compile(r"^(?:Type|Syntax|Reference|Range|URI|Eval|Aggregate|Timeout)?Error\b")
_DIRECTORY = re.compile(r"\[data\]/(?:backup-work|assets|exports|logs|studio3d|modules/interaction3d)\b")
_NAMES = (
    "actor",
    "projectId",
    "projectName",
    "entityId",
    "entityName",
    "displayId",
    "displayName",
    "componentId",
    "componentName",
    "connectionName",
    "pairingId",
    "peer",
)
_BACKEND = frozenset({"授权服务", "系统后台", "摄像头中转", "Home Assistant"})
_LABEL_RISK = re.compile(
    r"(?i)://|/api/|/embed/|[<>{}]|Traceback|\b(?:SELECT|INSERT|UPDATE|DELETE)\b|cookie|authorization|bearer|token|激活码|配对码|密码|密钥|凭证[:：=]"
)
_LABEL_TOKEN = re.compile(r"[a-zA-Z_]+\.[a-zA-Z_][a-zA-Z0-9_.-]*|(?:\d{1,3}\.){3}\d{1,3}|[a-zA-Z0-9_-]{24,}")


def _technical(value: Any, fallback: str = "未记录") -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", value):
        return fallback
    if value.startswith("eyJ") and value.count(".") == 2:
        return fallback
    return value


def _environment(agent: Any) -> str:
    if not isinstance(agent, str):
        return "未记录"
    platform = next((name for name in ("iPad", "iPhone", "Android", "Windows", "Macintosh", "Linux") if name in agent), "")
    match = re.search(r"\b(Chrome|Firefox|Version|CriOS|Edg)/(\d+)", agent)
    browser = ""
    if match:
        browser = "Safari" if match[1] == "Version" else f"{match[1]} {match[2]}"
    return " · ".join(filter(None, (platform, browser))) or "未记录"


def _when(row: dict[str, Any]) -> str:
    context = row.get("context") or {}
    value = context.get("requestTimestamp")
    if not value and context.get("requestEvidence"):
        return "单次时间缺失"
    value = value or row.get("lastTimestamp") or row.get("timestamp")
    try:
        stamp = datetime.fromisoformat(str(value))
        if not stamp.tzinfo:
            stamp = stamp.replace(tzinfo=UTC)
        return stamp.astimezone(UTC).isoformat()
    except (TypeError, ValueError):
        return "未记录"


def _backend(row: dict[str, Any]) -> bool:
    ctx = row.get("context") or {}
    server_control = row.get("category") == "设备操作" and ctx.get("correlationId") == row.get("id")
    return (not row.get("clientTimestamp") and row.get("source") in _BACKEND) or server_control


def diagnosis_text(anchor: dict[str, Any], linked: list[dict[str, Any]], storage: dict[str, Any]) -> str:
    """只有精确匹配本次 requestId 的记录才作为步骤；同组其它记录分开说明。"""

    selected = anchor.get("context") or {}
    rid = selected.get("requestId")
    rows = {anchor["id"]: anchor}
    rows.update((row.get("id"), row) for row in linked if row.get("id"))
    exact = [
        row
        for row in rows.values()
        if row["id"] == anchor["id"] or (rid and (row.get("context") or {}).get("requestId") == rid)
    ]
    roots = [row for row in exact if _backend(row) and is_abnormal(row)]

    def evidence_score(row: dict[str, Any]) -> int:
        ctx = row.get("context") or {}
        return sum(bool(ctx.get(key)) for key in ("causeReason", "causeLocation", "exceptionType", "reason"))

    root = max(roots, key=evidence_score, default=anchor)
    context = root.get("context") or {}
    client = next((row for row in exact if not _backend(row)), selected)
    identities = {
        str(ctx[key])
        for row in rows.values()
        for ctx in [row.get("context") or {}]
        for key in _NAMES
        if ctx.get(key)
    }
    names = sorted(identities, key=len, reverse=True)

    def label(value: Any, default: str = "未记录") -> str:
        if not isinstance(value, str) or not value.strip():
            return default
        text = safe_text(value, limit=256).splitlines()
        text = text[0] if text else ""
        for name in names:
            text = text.replace(name, "[已隐去]")
        if re.search(r"[\u3400-\u9fff]", text):
            if _LABEL_RISK.search(text):
                return default
            text = _LABEL_TOKEN.sub("[已隐去]", text)
            return text[:180]
        return default

    def operation(ctx: dict[str, Any]) -> str:
        _phase: str = str(ctx.get("phase") or "")
        return label(ctx.get("operation"), PHASE_LABELS.get(_phase, "未记录"))

    result = "降级" if context.get("eventType") == "降级提示" else "异常，操作结果须核对"
    if roots and type(context.get("status")) is int and context["status"] >= 400:
        result = "请求失败，实际执行结果须核对"
    operation_name = operation(context)
    if operation_name == "未记录":
        operation_name = operation(client)
    if operation_name == "未记录":
        operation_name = root["category"]
    _code: str = str(context.get("code") or "")
    fallback_reason = {
        "ADMIN_LOGIN_DENIED": "管理员登录验证未通过。",
        "DISPLAY_PAIRING_DENIED": "展示设备配对验证未通过。",
        "COVER_HISTORY_READ_FAILED": "窗帘位置记忆读取失败，旧记录缺少具体原因。",
        "COVER_HISTORY_WRITE_FAILED": "窗帘位置记忆写入失败，旧记录缺少具体原因。",
    }.get(_code, "未取得可安全转发的具体原因")
    rule = label(context.get("validationRule"), "")
    reason = label(context.get("causeReason"), label(context.get("reason"), rule or fallback_reason))
    if "服务未提供具体错误原因" in reason:
        reason = "未取得后台具体原因"
    lines = [
        "HA Bridge 故障诊断",
        f"操作：{operation_name}",
        f"结果：{label(context.get('persistenceState'), result)}",
        f"原因：{reason}",
        f"建议：{label(context.get('hint'), '请核对操作结果和日志完整性。')}",
        "",
        "【定位】",
        f"发生时间：{_when(root)}",
        f"所选事件：{_technical(anchor['id'])}",
        f"请求编号：{_technical(rid)}",
        f"后台事件：{_technical(root['id']) if roots else '未取得'}",
        f"阶段：{PHASE_LABELS.get(str(context.get('phase') or ''), '未记录')}",
        f"诊断代码：{_technical(context.get('code'))}",
    ]
    if context.get("stage"):
        lines.append("环节：" + label(context["stage"]))
    if context.get("code") == "INTERACTION3D_CONFIG_INVALID" and context.get("componentId"):
        fingerprint = hashlib.sha256(str(context["componentId"]).encode()).hexdigest()[:12]
        lines.append("控件标识：" + fingerprint)
    path = context.get("configurationPath")
    if isinstance(path, str) and re.fullmatch(r"[a-zA-Z0-9_.\[\]?]{1,240}", path):
        lines.append("配置字段：" + path)
    if rule and rule != reason:
        lines.append("首项校验：" + rule)
    if type(context.get("validationOmitted")) is int:
        lines.append(f"校验列表已截断，另有 {context['validationOmitted']} 项未展开。")
    for key, title in (("status", "HTTP"), ("upstreamStatus", "HA HTTP"), ("errno", "系统错误号"), ("durationMs", "耗时（毫秒）")):
        if type(context.get(key)) in (int, float):
            lines.append(f"{title}：{context[key]}")
    details = str(root.get("details") or "")
    js_error = _JS_ERROR.match(details)
    _exc_type = context.get("exceptionType")
    if _exc_type or js_error:
        _src = _exc_type or (js_error[0] if js_error else "")
        lines.append("底层异常：" + _technical(_src, "未记录"))
    location = str(context.get("causeLocation") or "")
    directory = _DIRECTORY.search(details)
    if directory:
        lines.append("业务目录：" + directory[0])
    if not roots:
        script = _SCRIPT.fullmatch(str(context.get("path") or "")) or _SCRIPT.search(details)
        if script and ".." not in script[1] and len(script[1]) <= 150:
            line = context.get("line") if type(context.get("line")) is int else script[2]
            lines.append("浏览器脚本：" + script[1] + (f":{line}" if line else ""))
    frames = list(
        dict.fromkeys(
            f"{m[1]}:{m[2]}"
            for m in _FRAME.finditer(details + "\n" + location)
            if ".." not in m[1] and len(m[1]) <= 180
        )
    )
    lines.append("精简栈：" + (" → ".join(frames[-6:]) or "未取得可用源码位置"))
    if rid:
        lines.extend(["", "【本次请求】"])
        for row in sorted(exact, key=_when)[:12]:
            ctx = row.get("context") or {}
            code = _technical(ctx.get("code"), "")
            step = operation(ctx)
            if step == "未记录":
                step = row.get("category") or "事件"
            lines.append(f"{_when(row)} · {row['source']} · {step}" + (f" · {code}" if code else ""))
    if not roots:
        peer = next(
            (
                row
                for row in rows.values()
                if row.get("id") == selected.get("correlationId") and _backend(row) and is_abnormal(row)
            ),
            None,
        )
        if peer:
            clue = peer.get("context") or {}
            lines.extend(
                [
                    "",
                    "【仅同组线索，未证实属于本次请求】",
                    _technical(clue.get("code"), "") + " · " + label(clue.get("causeReason") or clue.get("reason")),
                ]
            )
    lines += [
        "",
        "【环境与完整性】",
        f"程序版本：{_technical(context.get('appVersion'))}",
        f"服务端前端修订：{_technical(context.get('frontendRevision'))}",
        f"浏览器修订：{_technical(client.get('clientFrontendRevision'))}",
        f"客户端：{_environment(client.get('userAgent') or context.get('userAgent'))}",
        f"同类累计：{root.get('repeatCount', 1)} 次",
        f"日志待写：{storage['pendingEvents']} 条 · 累计丢弃：{storage['droppedEvents']} 条",
    ]
    if not roots:
        lines.append(
            "未取得后台单次证据，请求是否到达主程序未知。"
            if not rid
            else "未取得后台单次证据，无法确认本次原因。"
        )
    if len(rows) > len(exact):
        lines.append("同组其他记录未作为本次请求的证据。")
    if len(exact) > 12 or len(linked) >= 48 or "截断" in details or len(frames) > 6:
        lines.append("步骤或技术详情已截断。")
    if "缺失" in details or "缺失" in str(context.get("requestEvidence") or ""):
        lines.append("部分原始证据缺失。")
    if not storage["healthy"]:
        lines.append("日志存储异常，记录可能不完整。")
    return "\n".join(lines)
