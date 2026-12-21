"""``runtime_kv`` 读写工具（对齐 shared/prisma/runtime-kv.util.ts）。

以 JSON 文本存放运行时缓冲数据（家庭模式运行日志等），键为业务标识。
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import delete, select

from .models import RuntimeKv


def load_runtime_kv(session, key: str) -> Any:
    row = session.execute(select(RuntimeKv).where(RuntimeKv.id == key)).scalar_one_or_none()
    if row is None or not row.data:
        return None
    try:
        return json.loads(row.data)
    except (TypeError, ValueError):  # fmt: skip
        return None


def delete_runtime_kv(session_factory, key: str) -> None:
    """删除一个键（不存在时静默）。

    与 ``persist_runtime_kv(key, 0)`` 的区别：写 0 会留下一条**行**，而这类键常常按
    会话 / 令牌哈希派生（每登录一次就是新键）。只置零不清行，等于把「撤销」变成
    「累积」，几年后 ``runtime_kv`` 里全是永不读取的残骸。
    """
    with session_factory() as session:
        session.execute(delete(RuntimeKv).where(RuntimeKv.id == key))
        session.commit()


def prune_runtime_kv(session_factory, prefix: str, *, keep: Any = None) -> int:
    """按前缀清理「值不合法 / 已过期」的行，返回删除条数。

    只处理值本身带过期时间的键：``keep(value) -> bool`` 返回真表示保留。
    没有 ``keep`` 时清理解析失败的行（JSON 损坏的残骸）。
    """
    removed = 0
    with session_factory() as session:
        rows = session.execute(select(RuntimeKv).where(RuntimeKv.id.startswith(prefix))).scalars().all()
        doomed: list[str] = []
        for row in rows:
            try:
                value = json.loads(row.data) if row.data else None
            except (TypeError, ValueError):  # fmt: skip
                doomed.append(row.id)
                continue
            if keep is not None and not keep(value):
                doomed.append(row.id)
        if doomed:
            session.execute(delete(RuntimeKv).where(RuntimeKv.id.in_(doomed)))
            session.commit()
            removed = len(doomed)
    return removed


def persist_runtime_kv(session_factory, key: str, value: Any) -> None:
    data = json.dumps(value, ensure_ascii=False, default=str)
    with session_factory() as session:
        row = session.execute(select(RuntimeKv).where(RuntimeKv.id == key)).scalar_one_or_none()
        if row is None:
            row = RuntimeKv(id=key, data=data)
            session.add(row)
        else:
            row.data = data
        session.commit()
