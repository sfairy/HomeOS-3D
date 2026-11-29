from __future__ import annotations

import re

#: uvicorn 日志器名 → 中文展示名。
#: 只列 uvicorn 自己的日志树：``uvicorn.access`` 是逐请求的访问日志，其余是它的内部阶段。
UVICORN_CONTEXT_ZH: dict[str, str] = {
    "uvicorn": "Web服务器",
    "uvicorn.error": "Web服务器",
    "uvicorn.access": "HTTP访问",
    "uvicorn.asgi": "ASGI",
    "uvicorn.lifespan": "应用生命周期",
    "uvicorn.lifespan.on": "应用生命周期",
    "uvicorn.lifespan.off": "应用生命周期",
    "uvicorn.protocols.http": "HTTP协议",
    "uvicorn.protocols.websockets": "WebSocket协议",
}

#: uvicorn 英文文案 → 中文（``pattern.match`` 从头匹配，未命中保持原文）
UVICORN_MESSAGE_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^Will watch for changes in these directories: (.+)$"), r"监听目录变更（热重载）: \1"),
    (
        re.compile(r"^Uvicorn running on (\S+) \(Press CTRL\+C to quit\)$"),
        r"服务已就绪: \1 (按 CTRL+C 退出)",
    ),
    (
        re.compile(r"^Started reloader process \[(\d+)\] using (.+)$"),
        r"已启动重载进程 [\1] (\2)",
    ),
    (re.compile(r"^Started server process \[(\d+)\]$"), r"服务进程已启动 [\1]"),
    # 「等待启动 / 关闭」是 uvicorn 的说法，读起来像正在等别人；用户看到的是应用在起停。
    (re.compile(r"^Waiting for application startup\.$"), "正在启动应用..."),
    (re.compile(r"^Application startup complete\.$"), "应用启动完成"),
    (re.compile(r"^Waiting for application shutdown\.$"), "正在停止应用..."),
    (re.compile(r"^Application shutdown complete\.$"), "应用已停止"),
    (re.compile(r"^Finished server process \[(\d+)\]$"), r"服务进程已退出 [\1]"),
    (re.compile(r"^Shutting down$"), "正在关闭"),
    # WebSocket：握手结果由 uvicorn 写进 ``uvicorn.error``，方括号标记是协议原文不是文案
    (
        re.compile(r'^(?P<client>\S+) - "WebSocket (?P<path>[^"]+)" \[accepted\]$'),
        r"WebSocket 已连接: \g<path>(来源 \g<client>)",
    ),
    (
        re.compile(r'^(?P<client>\S+) - "WebSocket (?P<path>[^"]+)" (?P<status>\d{3})$'),
        r"WebSocket 握手失败(\g<status>): \g<path>(来源 \g<client>)",
    ),
    # 连接生命周期由 ``websockets`` 库打在同一个日志器上，没有客户端/路径信息
    (re.compile(r"^connection open$"), "WebSocket 连接已建立"),
    (re.compile(r"^connection closed$"), "WebSocket 连接已关闭"),
    (
        re.compile(r"^connection rejected \((?P<status>\d+) (?P<reason>.+)\)$"),
        r"WebSocket 连接被拒(\g<status> \g<reason>)",
    ),
)

#: 状态去重补在消息尾部的折叠注记（全角 / 半角括号都认：控制台规整会把全角转半角）
_FOLD_NOTE_RE = re.compile(r"(?:（同类已折叠\s*\d+\s*条）|\(同类已折叠\s*\d+\s*条\))$")


def is_uvicorn_logger(name: str) -> bool:
    """是否属于 uvicorn 的日志树（``uvicorn`` / ``uvicorn.access`` / …）。"""
    return name == "uvicorn" or name.startswith("uvicorn.")


def localize_uvicorn_context(name: str) -> str | None:
    """uvicorn 日志器名 → 中文展示名；不是 uvicorn 的日志器返回 ``None``（由调用方决定怎么显示）。"""
    if not is_uvicorn_logger(name):
        return None
    return UVICORN_CONTEXT_ZH.get(name) or UVICORN_CONTEXT_ZH["uvicorn"]


def localize_uvicorn_message(text: str) -> str:
    """uvicorn 英文文案 → 中文；未命中规则时原样返回（fail-open，绝不丢信息）。

    先摘掉去重过滤器补在尾部的折叠注记（``（同类已折叠 N 条）``，见
    ``status_log_dedupe.FOLD_NOTE``）再匹配：本模块的规则都以 ``$`` 结尾，不摘注记的话
    命中折叠的那一行会退回英文 —— 实测 ``connection open(同类已折叠10条)`` 就是这么来的。
    """
    note = ""
    folded = _FOLD_NOTE_RE.search(text)
    if folded is not None:
        note = folded.group(0)
        text = text[: folded.start()]
    for pattern, repl in UVICORN_MESSAGE_RULES:
        if pattern.match(text):
            return pattern.sub(repl, text) + note
    return text + note


__all__ = [
    "UVICORN_CONTEXT_ZH",
    "UVICORN_MESSAGE_RULES",
    "is_uvicorn_logger",
    "localize_uvicorn_context",
    "localize_uvicorn_message",
]
