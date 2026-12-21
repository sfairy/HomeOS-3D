"""URL 清洗：把用户填写的上游地址收敛成可直接拼接的安全 base。

两个配置入口（连接发现 ``api/setup_discovery`` 与模型连接 ``api/agent``）各写了一份
逐字相同的校验：只接受 http/https、必须有主机、不得带凭据 / 查询串 / 片段，末尾斜杠要去掉。

为什么必须这么严：这些 base 会被拼成 ``{base}/api/...`` 再发请求，带查询串会让拼接结果
变成 ``http://x?a=1/api/...``（路径进了查询），带凭据则会出现在日志与错误响应里。
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

__all__ = ["safe_http_base"]


def safe_http_base(raw: Any) -> str | None:
    """返回规范化的 http(s) base（去末尾斜杠）；不合规返回 ``None``。

    ``None`` / 空串 / 非字符串一律视为「未填写」，同样返回 ``None`` —— 调用方据此区分
    「没配」与「配错了」（前者不报错，后者报 400）。
    """
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        parsed = urlsplit(text)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return None
    return text.rstrip("/")
