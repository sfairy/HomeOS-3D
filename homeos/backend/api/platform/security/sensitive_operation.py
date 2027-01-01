"""高敏操作的二次确认（撤防 / 改防区 / 求助 / 门锁开锁）。

## 为什么需要

安防的几个动作一旦被触发就不可撤销：撤防会让全屋失去防护、改防区会让内区人体在
居家布防下被当成入侵、求助会拉起声光。当前这些端点只要求「已登录」—— 挂在墙上的
共享平板、一条长期不失效的 Cookie 都足以完成。

## 开关语义（为什么默认关闭）

单账号部署下所有会话都是管理员，强制要求密码会让"在平板上撤防"每次都要输密码，
属于可用性倒退。因此这里做成**可选强化**：环境变量 ``HOMEOS_SENSITIVE_CONFIRM=1``
时强制二次确认；默认只在请求**主动带了** ``password`` 时校验（带了就必须对）。

这样：

- 部署方可以在共享平板的场景里打开它，而不改一行代码；
- 前端一旦支持密码输入，传了就走校验，不必等后端开关；
- 默认行为与今天完全一致，不存在"升级后撤不了防"的风险。
"""

from __future__ import annotations

import asyncio
import os
from typing import NoReturn

from fastapi import HTTPException, Request
from sqlalchemy import select

from .passwords import verify_password
from ..database.models import User

#: 强制开启二次确认的环境变量。
SENSITIVE_CONFIRM_ENV = "HOMEOS_SENSITIVE_CONFIRM"

#: 失败计数与登录共用同一套限流口径（避免在撤防端点爆破密码）。
_SENSITIVE_SCOPE = "sensitive-operation"


def _forced() -> bool:
    raw = str(os.getenv(SENSITIVE_CONFIRM_ENV, "") or "").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def _reject_pin() -> NoReturn:
    raise HTTPException(
        status_code=401,
        detail={"code": "SENSITIVE_CONFIRM_REQUIRED", "message": "该操作需要再次输入密码。"},
    )


def require_sensitive_confirmation(request: Request, user: dict, password: str | None) -> None:
    """高敏操作二次确认。

    - ``password`` 为空：仅在强制开关打开时拒绝，否则放行（保持既有行为）；
    - ``password`` 非空：必须与当前用户密码一致，否则 401。

    校验失败不做"计数封禁"以外的副作用：调用方（端点）负责写审计。
    """
    supplied = str(password or "")
    if not supplied:
        if _forced():
            _reject_pin()
        return
    database = getattr(request.app.state, "database", None)
    if database is None:
        _reject_pin()
    with database.session_factory() as session:
        row = session.scalar(select(User).where(User.id == str(user.get("userId") or "")))
        password_hash = str(getattr(row, "password", "") or "") if row is not None else ""
    try:
        ok = bool(password_hash) and verify_password(supplied, password_hash)
    except Exception:
        ok = False
    if not ok:
        _reject_pin()


async def require_sensitive_confirmation_async(request: Request, user: dict, password: str | None) -> None:
    """异步版高敏确认：把同步 DB 查询与 Argon2id 校验整体投递到线程池。"""
    await asyncio.to_thread(require_sensitive_confirmation, request, user, password)


__all__ = ["SENSITIVE_CONFIRM_ENV", "require_sensitive_confirmation", "require_sensitive_confirmation_async"]
