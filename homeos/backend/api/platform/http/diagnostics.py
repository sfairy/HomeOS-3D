"""请求级诊断：有界的中文 HTTP 诊断，**不读取请求体、不记录凭据**。

与上游 `app/request_diagnostics.py` 的分工一致：本模块只做「把一次请求的稳定事实
（操作名、实体 / 仪表盘编号、阶段事件、失败原因与排查建议）收敛成可落日志的字典」，
落盘与查询仍在 `modules/logs/global_log.py`、对外出口在 `modules/logs/routers/global_logs.py`。

设计约束：

1. **不读 body**：请求体里可能有密码、令牌、户型 JSON 全文。所有上下文只来自
   `request.url`、`request.headers`、`request.client` 与调用方显式传入的键值。
2. **有界**：阶段事件用固定长度队列，超出后只记次数（`deferred_diagnostics_dropped`），
   不让一个坏请求把日志撑爆。
3. **只保留错误契约**：`diagnostic_detail()` 把路由回显的任意 detail 收敛成
   `{code, hint, reason}`，避免把上游报文/内部路径原样写进日志。
"""

from __future__ import annotations

import errno
import math
import re
import sqlite3
import traceback
from typing import Any

from fastapi import HTTPException
from starlette.requests import Request

from ..runtime.log_vocabulary import BACKUP_PHASES

#: 慢请求阈值（毫秒）。与 `bootstrap/middleware.py` 的日志判定共用同一常量。
SLOW_REQUEST_MILLISECONDS = 2000

#: 单个请求最多保留的阶段事件条数；超出只累加丢弃计数。
_MAX_DEFERRED_EVENTS = 8

#: 请求上下文在 `request.state` 里的键（不跨请求复用，避免串号）。
STATE_KEY = "diagnostic_context"

#: 阶段事件队列在 `request.state` 里的键。
DEFERRED_KEY = "deferred_diagnostics"

#: 错误码 → 排查建议。只收录**有明确处置动作**的码；未命中的回落到分类建议。
CODE_HINTS: dict[str, str] = {
    "STORAGE_OPERATION_FAILED": "保留当前编辑，检查数据目录权限、剩余空间和挂载状态；保存是否完成以对应保存记录为准。",
    "PROJECT_REVISION_CONFLICT": "保留当前编辑，核对其他页面的保存结果，按冲突提示选择处理方式。",
    "STUDIO3D_REVISION_CONFLICT": "保留当前户型编辑，核对其他绘制窗口的最新修订，再按冲突提示处理。",
    "REQUEST_VALIDATION_FAILED": "按错误详情检查输入格式与范围。",
    "RESOURCE_NOT_FOUND": "确认请求的资源仍存在且未被移动或删除，再刷新页面重试。",
    "RESOURCE_READ_FAILED": "检查数据目录的读取权限、挂载状态与文件完整性后重试。",
    "RESOURCE_DECODE_FAILED": "资源文件内容无法解码，检查文件是否完整或重新生成该资源。",
    "RESOURCE_WRITE_FAILED": "保留当前内容，检查数据目录剩余空间与写入权限后重试。",
    "BACKUP_BUSY": "已有备份或恢复任务正在进行，请等待其完成后再试。",
    "BACKUP_FAILED": "核对备份文件、磁盘空间与存储权限后重试；恢复中断时先确认当前数据状态。",
    "UNHANDLED_EXCEPTION": "保留本次请求编号与日志，检查服务运行环境与数据文件状态。",
    "LICENSE_RESTRICTED": "查看管理端授权页的具体状态；重复点击设备按钮不能解除授权限制。",
    "HA_HISTORY_ENTITY_NOT_FOUND": "检查 HA 的历史记录功能及反向代理接口路径；这与本地实体目录缺失是不同的来源。",
    "DISPLAY_PROJECT_UNPAIRED": "请管理员检查显示设备是否仍配对，以及当前绑定的仪表盘是否正确。",
    "BACKUP_POST_RESTORE_FAILED": "业务恢复已提交，后续步骤未完成。请保留当前数据并查看具体错误，避免重复提交恢复。",
    "STUDIO_FILE_DELIVERY_FAILED": "草稿已提交到数据库，文件交付尚未完成。请保留当前编辑，检查存储空间和权限，再重新读取核对保存结果。",
    "VIEWER_AUTH_REQUIRED": "本次请求未携带登录或中控配对凭据，请打开相应登录或配对页面。",
    "ADMIN_AUTH_REQUIRED": "此操作需要管理员登录，请打开管理登录页面。",
    "DISPLAY_SESSION_REVOKED": "请检查当前中控设备的配对记录，并重新配对。",
    "ADMIN_SESSION_INVALID": "请重新登录管理员账号。",
}

#: 错误响应里的字段名 → 中文标签（校验失败可读化，只用于日志/提示，不改响应体）。
FIELD_LABELS: dict[str, str] = {
    "username": "账号",
    "email": "邮箱",
    "code": "验证码",
    "password": "密码",
    "passwordConfirmation": "确认密码",
    "confirmPassword": "确认密码",
    "currentPassword": "当前密码",
    "newPassword": "新密码",
    "newPasswordConfirmation": "确认新密码",
    "adminPassword": "管理员密码",
    "activationCode": "激活码",
    "backupPassword": "备份密码",
    "pairingCode": "配对码",
    "entityId": "实体",
    "projectId": "仪表盘",
    "componentId": "控件",
    "revision": "修订号",
    "name": "名称",
    "hours": "历史范围（小时）",
    "document": "仪表盘配置",
    "scene": "户型数据",
    "properties": "属性",
    "pages": "页面",
    "components": "控件",
    "data": "数据",
    "service": "服务参数",
    "baseUrl": "HA 服务地址",
    "accessToken": "HA 访问令牌",
    "verifyTls": "证书验证设置",
    "width": "宽度",
    "height": "高度",
    "x": "横向坐标",
    "y": "纵向坐标",
    "domain": "服务域",
    "body": "",
    "query": "",
    "path": "",
}

#: 精确路径 → 操作名。
_EXACT_OPERATIONS: dict[str, str] = {
    "/api/v1/auth/login": "管理员登录",
    "/api/v1/auth/logout": "结束管理员登录",
    "/api/v1/setup/admin": "设置管理员账号",
    "/api/v1/ha/test": "测试 Home Assistant 连接",
    "/api/v1/ha/services/call": "调用设备服务",
    "/api/v1/displays/pair": "绑定显示设备",
    "/api/v1/displays/pairing-code": "创建配对入口",
    "/api/v1/license/activate": "激活授权",
    "/api/v1/license/deactivate": "停用授权",
    "/api/v1/license/verify": "重新验证授权",
    "/api/v1/license/retry": "重新验证授权",
    "/api/v1/backups/restore": "恢复业务备份",
    "/api/v1/backups/inspect": "检查业务备份",
    "/api/v1/backups/export": "导出业务备份",
    "/api/v1/modules/interaction3d/control": "操作三维设备",
    "/api/v1/ha/history": "读取实体历史",
}

#: 前缀 → 操作名（按出现顺序匹配，先具体后笼统）。
_PREFIX_OPERATIONS: tuple[tuple[str, str], ...] = (
    ("/api/v1/ha/connection", "配置 Home Assistant 连接"),
    ("/api/v1/ha/", "访问 Home Assistant"),
    ("/api/camera", "读取摄像头画面"),
    ("/api/image", "读取实体图片"),
    ("/api/v1/modules/interaction3d/", "读取三维交互数据"),
    ("/api/v1/license", "检查授权"),
    ("/api/v1/auth", "账号操作"),
    ("/api/v1/fonts", "读取仪表盘字体"),
    ("/api/v1/assets", "访问图片素材"),
    ("/api/v1/material-themes", "访问材质主题"),
    ("/api/v1/displays", "访问显示设备配对"),
    ("/api/v1/updates", "检查版本更新"),
)

#: 资源型前缀：按方法区分读/写/删。
_RESOURCE_PREFIXES: tuple[tuple[str, str], ...] = (
    ("/api/v1/projects", "仪表盘"),
    ("/api/v1/studio3d", "户型"),
)

_ENTITY_ID = re.compile(r"[a-z0-9_]+\.[a-z0-9_]{1,230}")
_PROJECT_ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
_PROJECT_PATH = re.compile(r"/api/v1/projects/([A-Za-z0-9_-]{1,100})(?:/.*)?")
_MEDIA_ENTITY_PATH = re.compile(
    r"/api/(?:camera_proxy|camera_proxy_stream|camera_hls|image_proxy)/([a-z0-9_]+\.[a-z0-9_]+)"
)
_READ_METHODS = frozenset({"GET", "HEAD"})


def event_hint(category: str) -> str:
    """按日志分类给一句排查建议（与前端 `global-log.js` 的分类词表同源）。"""
    if category in {"连接", "实体同步"}:
        return "检查 Home Assistant 的运行状态、连接地址、访问令牌及网络连接。"
    if category in {"实时连接", "展示端连接"}:
        return "检查浏览器到 HomeOS 的网络、页面是否进入后台，以及反向代理的 WebSocket 连接。"
    if category == "设备操作":
        return "先确认设备实际状态，再检查 Home Assistant 连接和实体；本次命令可能已经执行。"
    if category == "摄像头":
        return "检查摄像头实体、视频来源及网络连接，并查看关联请求的具体原因。"
    if category == "授权":
        return "查看管理端授权状态，并检查服务器时间和联网情况。"
    if category == "中控设备":
        return "检查显示设备配对记录及绑定的仪表盘；配对凭据不会出现在日志中。"
    if category in {"3D 准备", "3D 图形", "3D 阴影", "模型预览"}:
        return "查看本条记录是否已回退到其他绘制方式；若画面仍异常，记录操作步骤并导出日志。"
    if category in {"界面", "配置", "资源加载"}:
        return "保留当前编辑，记录问题出现时的操作和时间，导出日志交给维护者检查。"
    return "记录问题发生时间与操作，导出本条及关联日志交给维护者检查。"


def _resource_operation(path: str, method: str, noun: str) -> str:
    if method in _READ_METHODS:
        return f"读取{noun}"
    if method == "DELETE":
        return f"删除{noun}"
    return f"保存{noun}数据"


def operation_name(path: str, method: str) -> str:
    """把「路径 + 方法」翻译成中文操作名（用于日志的 `operation` 字段）。"""
    upper = method.upper()
    exact = _EXACT_OPERATIONS.get(path)
    if exact:
        return exact
    if "/render-cache/" in path:
        return "读取三维画面缓存" if upper in _READ_METHODS else "写入三维画面缓存"
    if path.startswith("/api/v1/displays/pairing-codes/"):
        return "删除配对入口" if upper == "DELETE" else "修改配对入口"
    if path.startswith("/api/v1/displays/") and upper in {"PATCH", "DELETE"}:
        return "撤销显示设备配对" if upper == "DELETE" else "修改显示设备绑定"
    if path.startswith("/api/v1/studio3d/exports"):
        if upper == "POST":
            return "导出户型图片"
        if upper == "DELETE":
            return "删除户型图片"
        return "检查户型导出"
    for prefix, noun in _RESOURCE_PREFIXES:
        if path.startswith(prefix):
            return _resource_operation(path, upper, noun)
    for prefix, name in _PREFIX_OPERATIONS:
        if path.startswith(prefix):
            return name
    return "接口请求"


def request_entity_context(path: str, query: Any) -> dict[str, str]:
    """只从白名单路径里提取**已校验格式**的实体 / 仪表盘编号。"""
    context: dict[str, str] = {}
    if path in {"/api/v1/ha/history", "/api/v1/ha/weather/forecast"}:
        entity = str(query.get("entityId", "") or "")
        if _ENTITY_ID.fullmatch(entity):
            context["entityId"] = entity
    project = str(query.get("projectId", "") or "")
    if _PROJECT_ID.fullmatch(project):
        context["projectId"] = project
    match = _PROJECT_PATH.fullmatch(path)
    if match:
        context["projectId"] = match.group(1)
    match = _MEDIA_ENTITY_PATH.fullmatch(path)
    if match:
        context["entityId"] = match.group(1)
    return context


def _field_label(position: Any) -> str:
    if isinstance(position, int):
        return f"第 {position + 1} 项"
    text = str(position or "")
    return FIELD_LABELS.get(text, f"字段（{text[:30]}）")


#: FastAPI 会把请求体包在 ``body`` 下、查询参数包在 ``query`` 下；这些都是位置前缀，不是字段名。原样拼进文案会得到「字段（body）两次输入的密码不一致」这种句子。
_LOCATION_PREFIXES = frozenset({"body", "query", "path", "header", "cookie"})


def _validation_message(error: dict[str, Any]) -> str:
    positions = [
        part
        for part in (error.get("loc") or [])
        if isinstance(part, (str, int)) and not (isinstance(part, str) and part in _LOCATION_PREFIXES)
    ]
    parts = [_field_label(part) for part in positions]
    where = " › ".join(parts) or "请求参数"
    message = str(error.get("msg") or "").removeprefix("Value error, ").strip()
    if not message:
        return f"{where}未通过校验。"
    if re.search(r"[\u4e00-\u9fff]", message):
        # 业务自定义校验器抛的中文本身就是完整句子（且常已自报字段，如「密码至少 8 位…」）：再前缀一次字段名会得到「密码密码至少 8 位」。字段名已出现在句首时原样返回。
        label = parts[-1] if parts else ""
        if where == "请求参数" or message.startswith(where) or (label and message.startswith(label)):
            return message
        return where + message if message.startswith("是") else f"{where}{message}"
    kind = str(error.get("type") or "")
    context = error.get("ctx")
    ctx = context if isinstance(context, dict) else {}
    reasons = {
        "missing": "不能为空。",
        "int_parsing": "需要填写整数。",
        "int_type": "需要填写整数。",
        "float_parsing": "需要填写有效数字。",
        "float_type": "需要填写有效数字。",
        "string_type": "需要填写文本。",
        "bool_parsing": "需要填写是 / 否。",
        "string_too_short": _length_reason(ctx, "至少需要", "个字符", "长度不足。"),
        "string_too_long": _length_reason(ctx, "最多", "个字符", "长度超过限制。"),
        "too_short": _length_reason(ctx, "至少需要", "项", "数量不足。"),
        "too_long": _length_reason(ctx, "最多", "项", "数量超过限制。"),
        "greater_than_equal": _number_reason(ctx, "ge", "不能小于"),
        "less_than_equal": _number_reason(ctx, "le", "不能大于"),
        "literal_error": "不在允许的选项中。",
        "extra_forbidden": "是不支持的字段。",
    }
    return where + reasons.get(kind, "格式不正确，校验位置见日志详情。")


def _length_reason(ctx: dict[str, Any], word: str, unit: str, fallback: str) -> str:
    """用 pydantic ``ctx`` 里的长度上限拼出可执行文案（「至少需要 8 个字符。」）。"""
    for key in ("min_length", "max_length"):
        value = ctx.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return f"{word} {value} {unit}。"
    return fallback


def _number_reason(ctx: dict[str, Any], key: str, word: str) -> str:
    value = ctx.get(key)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return f"{word} {value}。"
    return "数值超出允许范围。"


def validation_reason(errors: Any) -> str:
    """把 Pydantic 校验错误收敛成一句中文（最多 4 条，其余归并为「另有 N 处」）。"""
    if not isinstance(errors, (list, tuple)):
        return "请求参数未通过校验。"
    items = [error for error in errors[:4] if isinstance(error, dict)]
    text = "；".join(dict.fromkeys(_validation_message(error) for error in items)) or "请求参数未通过校验。"
    extra = len(errors) - len(items)
    return text + (f"另有 {extra} 处参数问题，见详情。" if extra > 0 else "")


def _field_path(parts: Any) -> str:
    """Keep schema locations and array offsets, not untrusted dictionary keys."""
    if not isinstance(parts, (list, tuple)):
        return ""
    path = ""
    for part in parts[:16]:
        if type(part) is int:
            if 0 <= part <= 1000000:
                path += f"[{part}]"
                continue
        if isinstance(part, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", part):
            path += ("." if path else "") + part
            continue
        path += "[?]"
    return path[:240]


def diagnostic_detail(detail: Any) -> Any:
    """Keep the error contract, not arbitrary data echoed by a failing route."""
    if isinstance(detail, str) or detail is None:
        return detail[:300] if isinstance(detail, str) else detail
    if isinstance(detail, list):
        result: list[dict[str, Any]] = []
        for item in detail[:16]:
            if not isinstance(item, dict):
                continue
            entry = {key: item[key] for key in ("msg", "type") if isinstance(item.get(key), str)}
            if isinstance(item.get("loc"), (list, tuple)):
                entry["loc"] = [part for part in item["loc"][:12] if type(part) in {str, int}]
            if isinstance(item.get("ctx"), dict):
                limits = {
                    key: value
                    for key, value in item["ctx"].items()
                    if key in {"ge", "gt", "le", "lt", "max_length", "min_length", "multiple_of"}
                    and (type(value) is int or (type(value) is float and math.isfinite(value)))
                }
                if limits:
                    entry["ctx"] = limits
            result.append(entry)
        return result
    if isinstance(detail, dict):
        allowed = {"code", "hint", "reason", "message", "revision", "currentRevision", "expectedRevision"}
        result_dict: dict[str, Any] = {
            key: value
            for key, value in detail.items()
            if key in allowed and isinstance(value, (str, int, float, bool))
        }
        if isinstance(detail.get("errors"), list):
            result_dict["errors"] = diagnostic_detail(detail["errors"])
        config = detail.get("configuration")
        if result_dict.get("code") == "INTERACTION3D_CONFIG_INVALID" and isinstance(config, dict):
            projected: dict[str, Any] = {"path": _field_path(config.get("path")) or "properties"}
            if isinstance(config.get("componentId"), str):
                projected["componentId"] = config["componentId"][:128]
            if isinstance(config.get("reason"), str):
                projected["reason"] = config["reason"][:240]
            result_dict["configuration"] = projected
        return result_dict
    return None

def _state(request: Request) -> dict[str, Any]:
    existing = getattr(request.state, STATE_KEY, None)
    if isinstance(existing, dict):
        return existing
    fresh: dict[str, Any] = {}
    setattr(request.state, STATE_KEY, fresh)
    return fresh


def update_request_context(request: Request, *, finished: bool = False, **fields: Any) -> dict[str, Any]:
    """把若干稳定字段并进本次请求的诊断上下文，并**返回一份快照**。

    调用方（路由）在写日志时传 `context=update_request_context(request, ...)`：
    这样同一次请求内的多条记录共享同一组编号，便于按 `requestId` 关联。
    """
    context = _state(request)
    for key, value in fields.items():
        if value is None:
            continue
        context[key] = value
    if finished:
        context["finished"] = True
    return dict(context)


def log_operation(
    request: Request,
    level: str,
    source: str,
    category: str,
    message: str,
    *,
    finished: bool = True,
    **fields: Any,
) -> None:
    """写一条操作日志，并把稳定字段（``code`` / ``eventType`` / ``phase`` …）并进诊断上下文。

    路由里原本是「``global_log.append(level, source, category, message, context=update_request_context(...))``」
    五到十九行的写法，24 处各自展开一次。收成一处后：``finished=True`` 不会漏、字段顺序一致、
    日志仓储未装配时也不会抛（``getattr(...)`` 兜底与 ``remember_diagnostic_event`` 同口径）。
    """
    store = getattr(request.app.state, "global_log", None)
    if store is None:
        return
    store.append(
        level,
        source,
        category,
        message,
        context=update_request_context(request, finished=finished, **fields),
    )


_STORAGE_REASONS = {
    "ENOSPC": "磁盘剩余空间不足。",
    "EDQUOT": "磁盘配额不足，本次写入未完成。",
    "EACCES": "当前进程没有访问数据文件的权限。",
    "EPERM": "当前进程没有操作数据文件的权限。",
    "EROFS": "目标存储为只读，本次写入未完成。",
    "EIO": "存储设备读写失败。",
    "ENOENT": "目标文件或目录不存在。",
    "ENOTDIR": "目标路径不是有效目录。",
    "EISDIR": "目标路径不是有效文件。",
    "EMFILE": "进程打开的文件数已达上限。",
    "ENFILE": "系统打开的文件数已达上限。",
}


class ResourceHTTPError(HTTPException):
    """资源读取失败：带稳定的读取阶段，供统一异常处理器生成可分享诊断。"""

    def __init__(
        self,
        status_code: int,
        phase: str,
        fallback: str,
        error: BaseException | None = None,
        *,
        missing: bool = False,
        decoding: bool = False,
    ) -> None:
        self.phase = str(phase or "resource-read")[:80]
        self.fallback = fallback
        self.error = error
        self.missing = bool(missing)
        self.decoding = bool(decoding)
        self.error_name = "ResourceHTTPError"
        super().__init__(status_code=status_code, detail=fallback)


def remember_validation(request: Request, errors: Any) -> None:
    """把本次参数校验的首项要求与截断数量记进请求诊断上下文。"""
    if not isinstance(errors, list) or not errors:
        return
    first = errors[0] if isinstance(errors[0], dict) else {}
    location = _field_path(first.get("loc"))
    rule = _validation_message(first) if first else "参数不符合格式要求。"
    rule = re.sub(r"\s+", " ", str(rule or "")).strip()[:240]
    fields: dict[str, Any] = {}
    if location:
        fields["configurationPath"] = location[:240]
    if rule:
        fields["validationRule"] = rule
    omitted = max(0, len(errors) - 1)
    if omitted:
        fields["validationOmitted"] = min(omitted, 9999)
    update_request_context(request, **fields)


def _causes(error: BaseException) -> list[BaseException]:
    """按「最内层根因优先」展开异常链，处理循环引用与 ExceptionGroup。"""
    result: list[BaseException] = []
    seen: set[int] = set()

    def walk(current: BaseException, depth: int) -> None:
        if not isinstance(current, BaseException) or id(current) in seen or depth > 12:
            return
        seen.add(id(current))
        children = getattr(current, "exceptions", None)
        if isinstance(children, (tuple, list)) and children:
            for child in children:
                if isinstance(child, BaseException):
                    walk(child, depth + 1)
        cause = current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        if isinstance(cause, BaseException) and id(cause) not in seen:
            walk(cause, depth + 1)
        result.append(current)

    walk(error, 0)
    return result


def _storage_reason(error: BaseException) -> str:
    if isinstance(error, OSError):
        code = errno.errorcode.get(getattr(error, "errno", None) or -1)
        if code in _STORAGE_REASONS:
            return _STORAGE_REASONS[code]
        return "存储或文件操作失败。"
    if isinstance(error, sqlite3.Error):
        text = str(error).lower()
        if "readonly" in text or "read-only" in text:
            return _STORAGE_REASONS["EROFS"]
        if "locked" in text or "busy" in text:
            return "数据库正被其他操作占用，请稍后重试。"
        if "full" in text:
            return _STORAGE_REASONS["ENOSPC"]
        if "malformed" in text or "corrupt" in text:
            return "本地数据库文件已损坏，无法继续读取。"
        return "本地数据库操作失败。"
    if isinstance(error, UnicodeDecodeError):
        return "文件内容不是有效的 UTF-8 文本。"
    if isinstance(error, (ValueError, TypeError, KeyError)):
        return "数据格式不符合预期。"
    return "服务内部运行异常。"


def exception_context(error: BaseException) -> dict[str, Any]:
    """从异常链提取安全的归因字段：根因说明、异常类型、源码位置与系统错误号。"""
    causes = _causes(error)
    root = causes[0] if causes else error
    result: dict[str, Any] = {}
    reason = _storage_reason(root)
    if reason:
        result["causeReason"] = reason
    exception_type = type(root).__name__
    if isinstance(exception_type, str) and exception_type:
        result["exceptionType"] = exception_type[:120]
    code = getattr(root, "errno", None)
    if type(code) is int or (isinstance(code, str) and code.isdigit()):
        result["errno"] = int(code)
    location = ""
    for cause in causes:
        frames = traceback.extract_tb(getattr(cause, "__traceback__", None))
        if frames:
            frame = frames[-1]
            filename = str(frame.filename).replace("\\", "/")
            location = f"{filename}:{frame.lineno}"
            break
    if location:
        result["causeLocation"] = location[:500]
    return result


def failure_trace(error: BaseException) -> str:
    """精简堆栈：只保留异常链与源码位置，不复制局部变量和源码行。"""
    lines: list[str] = []
    causes = _causes(error)
    for cause in reversed(causes):
        prefix = f"{type(cause).__name__}: {re.sub(r'\s+', ' ', str(cause))[:240]}"
        lines.append(prefix)
        frames = traceback.extract_tb(getattr(cause, "__traceback__", None))
        for frame in frames[-12:]:
            filename = str(frame.filename).replace("\\", "/")
            lines.append(f'  File "{filename[:180]}", line {frame.lineno}, in {frame.name[:80]}')
    text = "\n".join(lines)
    if len(text) > 4000:
        head = text[:2400]
        tail = text[-1200:]
        text = head + "\n…【堆栈已截断，保留首尾】…\n" + tail
    return text


def backup_failure(context: dict[str, Any]) -> dict[str, Any]:
    """把备份/恢复请求的阶段与失败原因铺成用户可读的状态诊断。"""
    if not isinstance(context, dict):
        return {}
    phase = str(context.get("phase") or "")
    stage = BACKUP_PHASES.get(phase) or str(context.get("stage") or "")
    reason = str(context.get("causeReason") or context.get("reason") or "").strip()
    result: dict[str, Any] = {}
    if stage:
        result["stage"] = stage[:80]
    if not reason:
        if "恢复" in stage or phase.startswith(("restore", "rollback", "reindex", "resume")):
            reason = f"备份恢复在“{stage or '执行'}”阶段未完成，已保留现场，请勿立即重复操作。"
        else:
            reason = f"备份处理在“{stage or '执行'}”阶段未完成，请核对当前备份文件与工作区状态。"
    result["reason"] = reason[:240]
    hint = str(context.get("hint") or "").strip()
    if not hint:
        hint = "核对备份文件、磁盘空间与存储权限后重试；若恢复中断，先查看当前部署是否已恢复运行再决定是否继续。"
    result["hint"] = hint[:400]
    return result


def public_failure(context: dict[str, Any]) -> dict[str, Any]:
    """统一把异常上下文翻译成对外安全的 reason/hint 字段。"""
    if not isinstance(context, dict):
        return {}
    phase = str(context.get("phase") or "")
    if phase in BACKUP_PHASES or str(context.get("stage") or ""):
        return backup_failure(context)
    result: dict[str, Any] = {}
    code = context.get("code")
    hint = context.get("hint") or (CODE_HINTS.get(str(code)) if code else None) or event_hint(str(context.get("category") or ""))
    if hint:
        result["hint"] = str(hint)[:400]
    reason = context.get("causeReason") or context.get("reason")
    if isinstance(reason, str) and reason.strip():
        result["reason"] = reason.strip()[:240]
    return result


def remember_diagnostic_event(
    request: Request,
    event: dict[str, Any] | None = None,
    *,
    level: str | None = None,
    message: str | None = None,
    **fields: Any,
) -> None:
    """记一条立即写入的阶段事件；也接受日志事件 dict 以记录其编号。"""
    if isinstance(event, dict):
        event_id = event.get("id")
        if isinstance(event_id, str) and event_id:
            request.state.diagnostic_event_id = event_id
        return
    if level is None or message is None:
        return
    store = getattr(request.app.state, "global_log", None)
    if store is None:
        return
    context = update_request_context(request, **fields)
    entry = store.append(level, "系统后台", "请求阶段诊断", message, context=context)
    if isinstance(entry, dict) and isinstance(entry.get("id"), str):
        request.state.diagnostic_event_id = entry["id"]


def defer_diagnostic(
    request: Request,
    level: str | None = None,
    source: str = "系统后台",
    category: str = "请求阶段诊断",
    message: str | None = None,
    context: dict[str, Any] | None = None,
    **fields: Any,
) -> None:
    """记录一条延后到响应写完后再落盘的阶段事件。"""
    queue = getattr(request.state, DEFERRED_KEY, None)
    if not isinstance(queue, list):
        queue = []
        setattr(request.state, DEFERRED_KEY, queue)
    if len(queue) >= _MAX_DEFERRED_EVENTS:
        dropped = int(getattr(request.state, "deferred_diagnostics_dropped", 0)) + 1
        request.state.deferred_diagnostics_dropped = dropped
        return
    snapshot = update_request_context(request, **fields)
    if isinstance(context, dict):
        base = {
            key: snapshot[key]
            for key in (
                "code",
                "hint",
                "reason",
                "status",
                "eventType",
                "operation",
                "durationMs",
                "persistenceState",
            )
            if key in snapshot
        }
        merged = {**base, **context}
    else:
        merged = snapshot
    queue.append(
        {
            "level": level or "info",
            "source": source or "系统后台",
            "category": category or "请求阶段诊断",
            "message": message or "",
            "context": merged,
        }
    )


def http_error_context(
    request: Request,
    *,
    status: int,
    duration_ms: float,
    error: BaseException | None = None,
    owner_code: str | None = None,
) -> dict[str, Any]:
    """4xx/5xx 的公共上下文：状态、耗时、错误码与建议。"""
    context: dict[str, Any] = {
        "status": status,
        "durationMs": round(duration_ms, 1),
        "operation": operation_name(request.url.path, request.method),
    }
    if owner_code:
        context["code"] = owner_code
        context["reasonCode"] = owner_code
    if error is not None:
        cause = exception_context(error)
        context.update(cause)
        context.setdefault("code", type(error).__name__.upper())
        context.setdefault("reason", cause.get("causeReason") or str(error)[:200])
        context["hint"] = event_hint("界面")
    return context

def error_hint(context: dict[str, Any]) -> str:
    """按上下文里的 `code` 选排查建议，未命中回落到分类建议。"""
    code = str(context.get("code") or "")
    if code in CODE_HINTS:
        return CODE_HINTS[code]
    return event_hint(str(context.get("category") or ""))


def diagnostic_headers(request: Request) -> dict[str, str]:
    """错误响应头：稳定错误码 + 本次日志编号（便于用户报障时只给一个编号）。"""
    context = getattr(request.state, STATE_KEY, None) or {}
    headers: dict[str, str] = {}
    code = str(context.get("errorCode") or context.get("code") or "")
    if code:
        headers["X-HA-Bridge-Error-Code"] = code[:128]
    log_id = str(context.get("diagnosticEventId") or getattr(request.state, "diagnostic_event_id", "") or "")
    if log_id:
        headers["X-HA-Bridge-Log-ID"] = log_id[:64]
    return headers


def tag_error(request: Request, *, error_code: str, message: str) -> None:
    """异常处理器调用：把稳定错误码写进请求状态，供响应头与日志复用。"""
    from .errors import resolve_api_error_code

    resolved = resolve_api_error_code(message) or error_code
    context = _state(request)
    context.setdefault("errorCode", resolved)


def round_ms(value: float) -> float:
    """毫秒保留 1 位小数；非有限值按 0 处理（避免 JSON 里出现 NaN）。"""
    if not math.isfinite(value):
        return 0.0
    return round(value, 1)


__all__ = [
    "CODE_HINTS",
    "DEFERRED_KEY",
    "FIELD_LABELS",
    "SLOW_REQUEST_MILLISECONDS",
    "STATE_KEY",
    "ResourceHTTPError",
    "backup_failure",
    "defer_diagnostic",
    "diagnostic_detail",
    "diagnostic_headers",
    "error_hint",
    "event_hint",
    "exception_context",
    "failure_trace",
    "http_error_context",
    "operation_name",
    "public_failure",
    "remember_diagnostic_event",
    "remember_validation",
    "request_entity_context",
    "round_ms",
    "tag_error",
    "update_request_context",
    "validation_reason",
]
