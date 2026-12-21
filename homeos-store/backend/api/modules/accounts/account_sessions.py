"""账号登录会话清理与管理员标记刷新（admin/store 共享）。"""
from __future__ import annotations

from sqlalchemy import select

from ...platform.database.models import AccountSession
from ...platform.runtime.clock import utcnow


def drop_account_sessions(session, account_id: str, *, keep_hash: str | None = None) -> int:
    """清掉某个账号的全部登录会话，返回删除条数。

    keep_hash 给定时保留该会话（改密码 / 改邮箱只踢其它设备，当前设备不下线）。
    """
    records = list(
        session.scalars(select(AccountSession).where(AccountSession.account_id == account_id))
    )
    removed = 0
    for record in records:
        if keep_hash is not None and record.id_hash == keep_hash:
            continue
        session.delete(record)
        removed += 1
    return removed


def mark_admin_sessions(session, account_id: str) -> int:
    """给某个账号全部未过期会话打上管理员标记，返回被更新的会话数。

    后台接口（AdminAccount）同时校验账号的 is_admin 与本次会话的
    is_admin_session。运营显式提权后，用户**已经登录**的会话要在服务端刷新标记，
    否则他得退出重登才看得见后台入口——「刚给了权限却进不去」。
    """
    moment = utcnow()
    records = list(
        session.scalars(
            select(AccountSession).where(
                AccountSession.account_id == account_id,
                AccountSession.expires_at > moment,
                AccountSession.is_admin_session.is_(False),
            )
        )
    )
    for record in records:
        record.is_admin_session = True
    return len(records)


__all__ = ["drop_account_sessions", "mark_admin_sessions"]
