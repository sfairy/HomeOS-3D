'''配置阶段与历史/运行时失败所用的连接提示消息（中文）。'''
from __future__ import annotations

import hashlib
import json
import re

import httpx


def connection_diagnostic_context(connection: object) -> dict[str, str]:
    """连接的可关联指纹：名称 + 配置版本（**不含**凭据本身）。

    指纹把 ``id / base_url / verify_tls / 加密令牌`` 一起哈希，因此「同一台 HA 换了地址
    或令牌」会被识别成不同的版本，日志里不会把两次不同的连接失败混成一组。
    """
    connection_id = getattr(connection, "id", None)
    base_url = getattr(connection, "base_url", None)
    if not isinstance(connection_id, (str, int)) or not isinstance(base_url, str):
        return {}
    identity = json.dumps(
        [
            str(connection_id),
            base_url,
            getattr(connection, 'verify_tls', None),
            getattr(connection, 'encrypted_access_token', ''),
        ],
        separators=(',', ':'),
    )
    return {
        'connectionName': str(getattr(connection, 'name', '') or ''),
        'connectionRevision': hashlib.sha256(identity.encode()).hexdigest()[:16],
    }


def is_certificate_error(error: Exception) -> bool:
    current: BaseException | None = error
    for _ in range(6):
        detail = str(current).lower()
        if 'certificate' in detail or 'cert_verify' in detail:
            return True
        if current.__cause__ is None:
            break
        current = current.__cause__
    return False

def connection_error_message(error: Exception | str | None) -> str | None:
    if error is None:
        return None
    text = str(error)
    if not text and not isinstance(error, Exception):
        return None
    causes: list[BaseException | str] = [error]
    while isinstance(causes[-1], Exception) and (cause := causes[-1].__cause__) is not None and len(causes) < 6:
        causes.append(cause)
    detail = ' '.join(str(cause) for cause in causes).lower()
    if '解密' in text or '密钥文件' in text:
        return '无法读取已保存的 HA 访问令牌，请检查原有 secrets 密钥目录是否保留且可读取，或重新填写长期访问令牌。'
    if text.startswith('连接协议与服务不匹配'):
        return text
    if 'certificate' in detail or 'cert_verify' in detail or '证书' in detail:
        if 'expired' in detail or '过期' in detail:
            return 'Home Assistant 安全证书已过期，请更新证书后重试。'
        if any(word in detail for word in ('hostname mismatch', 'ip address mismatch', 'not valid for', '域名不匹配', '地址不匹配')):
            return '安全证书与填写的地址不匹配，请使用证书对应的域名连接。'
        return 'Home Assistant 安全证书不受信任或证书链不完整。请检查证书；使用自签名证书时，可在高级设置中明确选择仅对此连接跳过验证。'
    if any(word in detail for word in ('wrong_version_number', 'record layer failure', 'unknown protocol', 'http request', 'ssl:')):
        return '连接协议与服务不匹配，请确认该地址实际使用普通连接还是 HTTPS；关闭证书验证不能解决此问题。'
    if any(word in detail for word in ('token', 'auth_invalid', 'unauthorized', 'forbidden')) or re.search(r'\b(401|403)\b', detail):
        return 'Home Assistant 访问令牌无效、已失效或权限不足，请检查令牌和反向代理的访问限制。'
    if any(isinstance(cause, (TimeoutError, httpx.TimeoutException)) for cause in causes) or 'timeout' in detail or 'timed out' in detail:
        return '连接 Home Assistant 超时，请检查地址、端口及 HomeOS 所在设备的网络。'
    if any(word in detail for word in ('name or service not known', 'nodename nor servname', 'getaddrinfo', 'name resolution')):
        return '无法解析 Home Assistant 域名，请检查域名及 HomeOS 所在设备的 DNS 设置。'
    if 'refused' in detail:
        return 'Home Assistant 拒绝连接，请确认服务已启动，且填写的端口正确。'
    if any(word in detail for word in ('no route', 'network is unreachable', 'all connection attempts failed', 'connection reset', 'connection aborted')):
        return '无法连接 Home Assistant，请检查实际地址、端口、防火墙及 HomeOS 所在设备的网络。'
    if re.search(r'\b429\b', detail):
        return 'Home Assistant 或反向代理请求过于频繁，请稍后重试，并检查访问频率限制。'
    if 'websocket' in detail or 'opening handshake' in detail or 'close frame' in detail:
        return 'Home Assistant 实时连接失败或中断，请检查网络及反向代理是否支持 WebSocket。'
    status = re.search(r"\b(?:http\s*|status(?: code)?[ :\']*)(\d{3})\b", detail)
    if status:
        code = int(status[1])
        if code == 404:
            return '该地址没有 Home Assistant 接口，请检查服务端口及反向代理路径，不要填写仪表盘页面路径。'
        if 300 <= code < 400:
            return '该地址发生了跳转，请填写跳转后的 Home Assistant 服务地址，或检查反向代理登录限制。'
        if code >= 500:
            return f'Home Assistant 或反向代理暂时不可用（{code}），请稍后重试。'
        return f'Home Assistant 请求未成功（{code}），请检查服务和反向代理配置。'
    if re.search('[一-鿿]', text) and not re.search(r'[：:]\s*[A-Za-z\[{]', text):
        return text[:1000]
    return '连接 Home Assistant 失败，请检查服务地址和网络；详细原因可在日志中查看。'


def endpoint_failure_reason(error: BaseException | str) -> str:
    """把单个端点的探测失败压成一句短语，供「内网与外网都连不上」的汇总行使用。

    ``connection_error_message`` 给的是「怎么办」的整句建议；多个端点要拼进同一行日志时，
    每段都贴完整建议会把真正的原因淹掉。这里只回答「为什么」：网络不可达、HTTP 404、
    令牌无效……完整建议仍由界面上的错误提示负责。
    """
    text = str(error or '').strip()
    if not text:
        # httpx 的超时/连接异常常常没有消息体（如 httpx.ReadTimeout()），直接 str() 只会得到空串，
        # 日志里就剩一个光秃秃的「连接失败」。这里按异常类型补一句人话。
        name = type(error).__name__.casefold() if isinstance(error, BaseException) else ''
        if 'timeout' in name:
            return '连接超时'
        if 'connect' in name:
            return '连接失败'
        return '请求失败'
    detail = text.casefold()
    if '解密' in text or '密钥文件' in text:
        return '访问令牌无法解密'
    if any(word in detail for word in ('certificate', 'cert_verify')) or '证书' in text:
        return '证书不受信任'
    if any(word in detail for word in ('token', 'auth_invalid', 'unauthorized', 'forbidden')) or re.search(r'\b(401|403)\b', detail):
        return '访问令牌无效或权限不足'
    if 'timed out' in detail or 'timeout' in detail:
        return '连接超时'
    if any(word in detail for word in ('name or service not known', 'nodename nor servname', 'getaddrinfo', 'name resolution')):
        return '域名解析失败'
    if 'refused' in detail:
        return '连接被拒绝'
    if any(word in detail for word in ('no route', 'network is unreachable', 'all connection attempts failed', 'connection reset', 'connection aborted')):
        return '网络不可达'
    if 'websocket' in detail or 'opening handshake' in detail or 'close frame' in detail:
        return 'WebSocket 握手失败'
    status = re.search(r'\b(?:http|status(?: code)?[ :\']*)\s*(\d{3})\b', detail)
    if status:
        return f'HTTP {status.group(1)}'
    return text[:60] or '连接失败'


# ── 诊断增强（0.9.7）─────────────────────────────────────────────────────────
# 统一的故障字段：阶段、错误码、上游 HTTP 状态、可执行建议与超时结果未知提示。
# 路由层只负责传入阶段/操作名，文案与脱敏提取集中在这里，避免不同入口漂移。

import re as _re

from .exceptions import HAAuthError as _HAAuthError
from ....platform.core.http.diagnostics import exception_context as _exception_context

_HTTP_STATUS_RE = _re.compile(r"\bHTTP\s*(\d{3})\b", _re.IGNORECASE)


def _error_text(error: BaseException) -> str:
    parts = [str(error)]
    cause = error.__cause__
    while cause is not None:
        parts.append(str(cause))
        cause = cause.__cause__
    return " ".join(part for part in parts if part).strip()


def upstream_status_of(error: BaseException) -> int | None:
    """从异常链提取上游 HTTP 状态码（httpx 响应或中文错误文案里的 HTTP xxx）。"""
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        response = getattr(current, "response", None)
        status_code = getattr(response, "status_code", None)
        if isinstance(status_code, int):
            return status_code
        match = _HTTP_STATUS_RE.search(str(current))
        if match:
            return int(match.group(1))
        current = current.__cause__ or current.__context__
    return None


def is_timeout_error(error: BaseException) -> bool:
    if isinstance(error, TimeoutError):
        return True
    text = _error_text(error).lower()
    return "timeout" in text or "timed out" in text or "超时" in text


def is_stream_unsupported_error(error: BaseException) -> bool:
    """摄像头实时流不受支持：HA 常见答复为 HTTP 404/405/501 或明确说不支持 stream。"""
    status = upstream_status_of(error)
    text = _error_text(error).lower()
    mentions_stream = "stream" in text or "实时流" in text or "hls" in text
    unsupported = any(
        marker in text
        for marker in (
            "not supported",
            "unsupported",
            "不支持",
            "stream_source",
            "no stream",
            "stream not",
        )
    )
    if mentions_stream and (unsupported or status in {404, 405, 406, 501}):
        return True
    return status in {405, 501} and mentions_stream


def ha_failure_fields(
    error: BaseException,
    *,
    phase: str,
    operation: str | None = None,
    device_uncertain: bool = False,
) -> dict[str, object]:
    """构造 HA 故障诊断字典（可并入 HTTPException.detail 与日志上下文）。

    ``device_uncertain`` 表示控制类动作（服务调用/窗帘/摄像头等）可能已经到达设备：
    超时时不能鼓励用户直接重试，必须提示先核对设备实际状态。
    """
    fields: dict[str, object] = {
        "phase": phase,
        "code": "HA_OPERATION_FAILED",
        "reason": str(error) or type(error).__name__,
    }
    if operation:
        fields["operation"] = operation
    context = _exception_context(error)
    if context.get("causeReason"):
        fields["causeReason"] = context["causeReason"]
    errno = context.get("errno")
    if isinstance(errno, int):
        fields["errno"] = errno
    status = upstream_status_of(error)
    if status is not None:
        fields["upstreamStatus"] = status
    text = _error_text(error)
    lowered = text.lower()

    if is_stream_unsupported_error(error):
        fields["code"] = "HA_CAMERA_STREAM_UNSUPPORTED"
        fields["hint"] = "当前摄像头或集成不支持实时流，可改用快照/缩略图；若设备刚升级，请重启 Home Assistant 后重试。"
        return fields
    if isinstance(error, _HAAuthError) or status in {401, 403}:
        fields["code"] = "HA_AUTH_FAILED"
        if status in {401, 403}:
            fields["upstreamStatus"] = status
        fields["hint"] = "请在系统设置中重新核对 Home Assistant 地址与长期访问令牌，并确认令牌对目标实体有访问权限。"
        return fields
    if is_timeout_error(error):
        fields["code"] = "HA_TIMEOUT"
        if device_uncertain:
            fields["hint"] = (
                "等待 Home Assistant 回执超时，设备操作结果未知：请先核对设备实际状态，不要立即重复下发；"
                "仍失败时检查 HA 与设备连接。"
            )
            fields["deviceOperationUncertain"] = True
        else:
            fields["hint"] = "请求 Home Assistant 超时，请检查 HA 服务是否响应缓慢、网络是否可达以及集成是否卡顿。"
        return fields
    if errno == 30 or "read-only file system" in lowered or "erofs" in lowered:
        fields["code"] = "HA_STORAGE_READ_ONLY"
        fields["hint"] = "Home Assistant 运行在只读文件系统上（EROFS），无法写入配置或缓存；请检查挂载权限后再试。"
        return fields
    if status in {400, 422}:
        fields["code"] = "HA_BAD_REQUEST"
        fields["hint"] = "Home Assistant 拒绝了请求参数或实体操作，请检查实体状态、服务参数及集成日志。"
        return fields
    if status == 404:
        fields["code"] = "HA_NOT_FOUND"
        fields["hint"] = "Home Assistant 未找到目标实体、服务或资源，请先同步实体目录并确认集成提供该能力。"
        return fields
    if status is not None and status >= 500:
        fields["code"] = "HA_UPSTREAM_ERROR"
        fields["hint"] = "Home Assistant 或设备集成返回服务器错误，请查看 Home Assistant 日志确认集成状态。"
        return fields
    if "无法连接" in text or "unreachable" in lowered or isinstance(error, ConnectionError):
        fields["code"] = "HA_UNREACHABLE"
        fields["hint"] = "无法连接 Home Assistant：请确认地址、端口、反向代理与网络可达。"
        return fields
    fields["hint"] = "请检查 Home Assistant 连接状态与集成日志后重试。"
    return fields


def ha_http_detail(
    error: BaseException,
    *,
    phase: str,
    operation: str | None = None,
    device_uncertain: bool = False,
) -> dict[str, object]:
    """生成 ``HTTPException.detail`` 结构化字典：message 保留原文供旧前端直接展示。"""
    fields = ha_failure_fields(error, phase=phase, operation=operation, device_uncertain=device_uncertain)
    return {"message": str(error) or type(error).__name__, **fields}


__all__ = [
    "ha_failure_fields",
    "ha_http_detail",
    "is_stream_unsupported_error",
    "is_timeout_error",
    "upstream_status_of",
]
