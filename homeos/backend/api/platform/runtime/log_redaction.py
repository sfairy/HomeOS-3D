"""平台公共文本原语：日志安全文本（敏感信息 / 本地路径脱敏与长度截断）。"""

from __future__ import annotations

import re
from typing import Any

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

_BACKUP_TICKET = re.compile(r"(/api/v1/backups/jobs/)[A-Za-z0-9_-]+|([/\\]backup-work[/\\])[0-9a-f]{32}")


def mask_backup_ticket(text: str) -> str:
    """把备份检查单 / 备份工作目录里的票据换成 ``[inspection]``。"""
    return _BACKUP_TICKET.sub(lambda match: f"{match.group(1) or match.group(2)}[inspection]", text)


_LOCAL_PATH = re.compile(
    r"""(?P<quote>['"])(?P<quoted>(?:[A-Za-z]:[\\/]|/)[^'"\r\n]+)(?P=quote)"""
    r"""|(?<![\w/\\\]])(?P<local>(?:[A-Za-z]:[\\/]|/(?:Users|home|private|var|tmp|opt|app|data|mnt|volume\d*|srv|root|usr|workspace)/)[^\r\n"'<>;,()，；]*)"""
    r"""|(?<![\w/\\\]])(?P<bare>(?:[A-Za-z]:[\\/]|/)[^\s'"<>,;()]+)"""
)
_SOURCE_PATH = re.compile(r'(?:^|/)((?:(?:backend|app)/api|frontend/(?:static|modules))/[\w./-]+\.(?:py|m?js)(?::\d+){0,2})$')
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


def safe_text(value: Any, *, limit: int) -> str:
    """日志安全文本：脱敏凭据/路径/查询串，并按 ``limit`` 截断。"""
    text = str(value or "").encode("utf-8", errors="replace").decode("utf-8", errors="replace").replace("\x00", "").strip()
    # 一次性的业务票据同样是凭据：备份检查单、备份工作目录都不该进日志。
    text = mask_backup_ticket(text)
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


__all__ = ["mask_backup_ticket", "safe_text"]
