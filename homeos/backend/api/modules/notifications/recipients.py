"""通知收件人归并（单用户登录授权口径）。

本机只有一个可登录账号（管理员）：家庭成员的 ``MEMBER`` 档案没有口令，无法登录、没有
自己的 WebPush 订阅，站内通知列表也只按当前登录的管理员过滤。因此点名某位成员、音箱
离线降级到成员手机、语音终端默认推送名单、以及从音箱创建的定时提醒，最终都必须落到
管理员账号及其订阅设备上，否则通知会入库却无人可见、推送也会因为「成员没有设备」而
静默失败。

这里只做一件事：把 ``targetUserIds`` 里的普通成员（或已不存在的旧 id）归并到管理员
id，管理员 id 保持原样并去重。没有管理员行（例如精简自检库）时原样返回，避免把测试
或未初始化环境里的收件人全部抹掉。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from sqlalchemy import func, select

from ...platform.database.models import User

logger = logging.getLogger("homeos.notification.recipients")


def normalize_household_recipients_sync(
    session_factory: Any,
    user_ids: list[str] | None,
) -> list[str] | None:
    """同步版：把成员收件人归并到管理员；查询失败时退化为去重原样返回。"""
    if user_ids is None:
        return None
    cleaned = list(dict.fromkeys(str(item).strip() for item in user_ids if str(item or "").strip()))
    if not cleaned:
        return []
    if session_factory is None:
        return cleaned
    try:
        with session_factory() as session:
            rows = session.scalars(select(User).where(User.id.in_(cleaned))).all()
            admin_id = session.scalars(
                select(User.id)
                .where(func.upper(User.role) == "ADMIN", User.is_active.is_(True))
                .order_by(User.created_at.asc())
                .limit(1)
            ).first()
            if not admin_id:
                admin_id = session.scalars(
                    select(User.id)
                    .where(func.upper(User.role) == "ADMIN")
                    .order_by(User.created_at.asc())
                    .limit(1)
                ).first()
    except Exception as exc:  # pragma: no cover - 精简装配 / 测试库无 users 表时容错
        logger.debug("解析家庭通知收件人失败，按原收件人投递: %s", exc)
        return cleaned
    if not admin_id:
        return cleaned
    admins = {str(row.id) for row in rows if str(getattr(row, "role", "") or "").upper() == "ADMIN"}
    out: list[str] = []
    for user_id in cleaned:
        # 管理员保留自己的身份；成员、停用/已删除账号都没有独立订阅设备，统一归并到管理员。
        effective = user_id if user_id in admins else str(admin_id)
        if effective not in out:
            out.append(effective)
    return out


async def normalize_household_recipients(
    session_factory: Any,
    user_ids: list[str] | None,
) -> list[str] | None:
    """异步版：在 worker 线程里查询数据库，供通知派发主流程使用。"""
    if user_ids is None:
        return None
    return await asyncio.to_thread(normalize_household_recipients_sync, session_factory, user_ids)
