"""语音工具族：共享唤醒词读写。

唤醒词的真源在音箱网关（见 ``domains/voice_device/wake_words.py``），本机只是镜像。
工具层与 HTTP 端点 ``PUT /agent/wake-words`` 共用同一套校验与 CAS 语义，
差别只有入口：模型说「把唤醒词改成小智小爱」时走这里。

写操作要求管理员：网关词表是全屋共享的，任何能对着音箱说话的人都能改会被滥用。
"""

from __future__ import annotations

import asyncio
from typing import Any

from .host import HomeToolsHost, _error_message, _s, logger
from ...voice_device.wake_words import current_words_snapshot

#: 修改类动作（需要管理员）。
WRITE_ACTIONS = frozenset({"add", "replace", "remove"})

#: 工具支持的动作用词。
ALLOWED_ACTIONS = frozenset({"list", "add", "replace", "remove"})


class HomeToolsVoiceMixin(HomeToolsHost):
    """唤醒词工具：读 / 追加 / 整表替换 / 删除。"""

    async def _manage_wake_words(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """按 ``action`` 读写网关词表；网关未配置时读操作回退本机镜像。"""
        action = _s(args.get("action")).strip().lower() or "list"
        if action not in ALLOWED_ACTIONS:
            return {"success": False, "message": "action 须为 list / add / replace / remove"}
        if action in WRITE_ACTIONS:
            # 双重闸门：未绑定执行身份（MCP 网关没绑用户）与普通成员都不能改全屋词表。
            # 参考实现的 HTTP 写端点同样是 owner-only；工具层如果只看 role，
            # actor=None 会因「缺省按 ADMIN」被放过，等于给了未绑定通道一个后门。
            if actor is None:
                return {
                    "success": False,
                    "blocked": True,
                    "message": "未绑定执行身份，禁止修改唤醒词。",
                }
            if str(getattr(actor, "role", "") or "ADMIN").upper() != "ADMIN":
                return {"success": False, "blocked": True, "message": "权限不足：修改唤醒词仅管理员可用。"}
        gateway = self._wake_words
        if gateway is None:
            if action == "list":
                return {
                    "success": True,
                    **current_words_snapshot(self._app_config),
                    "message": "语音网关未配置，以下是本机镜像词表。",
                }
            return {
                "success": False,
                "message": "语音网关未配置，请先在「设置 → 语音」填写网关地址与密钥。",
            }
        words = args.get("words")
        if action != "list" and not isinstance(words, list):
            return {"success": False, "message": "words 须为字符串数组（1-10 个）"}
        try:
            # 网关是同步 urllib 请求（局域网几十毫秒），放线程池，别占事件循环。
            if action == "list":
                snapshot = await asyncio.to_thread(gateway.read)
            else:
                snapshot = await asyncio.to_thread(gateway.update, action, words)
        except Exception as exc:  # 网关异常一律收敛成工具结果
            return self._wake_word_error(action, exc)
        payload = dict(snapshot) if isinstance(snapshot, dict) else {}
        return {"success": True, **payload}

    def _wake_word_error(self, action: str, exc: BaseException) -> dict[str, Any]:
        """网关错误 → 工具结果；读路径遇 503 退回本机镜像（与 HTTP 端点一致）。"""
        status = getattr(exc, "status", None)
        message = _error_message(exc) or "唤醒词网关请求失败"
        if action == "list" and status == 503:
            return {
                "success": True,
                **current_words_snapshot(self._app_config),
                "message": f"{message}已返回本机镜像词表。",
            }
        logger.warning("管家唤醒词操作失败（%s）: %s", action, message)
        return {"success": False, "message": message}


__all__ = [
    "ALLOWED_ACTIONS",
    "WRITE_ACTIONS",
    "HomeToolsVoiceMixin",
]
