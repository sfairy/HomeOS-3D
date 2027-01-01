"""Agent 长期记忆：设备 / 房间别名与用户偏好。

- **别名**：用户说「记住主灯是客厅主灯」后，快路径会先把「主灯」展开成
  「客厅主灯」再解析，从而命中确定性控制；LLM 路径也能从系统提示里看到偏好；
- **偏好**：如「记住我的偏好是晚上客厅灯火不要太亮」，以补充说明形式拼进系统提示；
- **作用域**：按登录用户隔离；未绑定身份时落到会话 / anon，不跨用户共享；
- **降级**：数据库不可用时退回进程内字典，不影响对话主流程。

数据表见 ``platform.core.models.AgentMemoryRow``。
"""

from __future__ import annotations

import asyncio
import functools
import logging
import re
import threading
from typing import Any

from sqlalchemy import delete, select

from ....platform.database.models import AgentMemoryRow
from ....platform.runtime.clock import now_ms

logger = logging.getLogger("homeos.agent.memory")


def _synchronized(method):
    """服务内缓存与数据库访问串行化（RLock：内部方法可重入）。"""

    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)

    return wrapper

#: 别名 / 偏好缓存有效期（避免每轮对话都查库）
CACHE_TTL_MS = 60_000
#: 记住：「记住主灯就是客厅主灯」/「把主灯叫做客厅主灯」
REMEMBER_PATTERNS = (
    re.compile(r"^(?:请)?记住[:：]?(?P<alias>[^，,。]{1,40}?)(?:就是|是|=|叫做|叫)(?P<target>[^。]{1,80})$"),
    re.compile(r"^把(?P<alias>[^，,。]{1,40}?)(?:叫做|称为|记作)(?P<target>[^。]{1,80})$"),
)
#: 偏好：「记住我的偏好是 …」
PREFERENCE_PATTERN = re.compile(r"^(?:请)?记住[:：]?(?:我|我的)?(?:偏好|习惯)(?:是|为|[:：])?(?P<value>.+)$")
#: 忘记：「忘记主灯」/「忘掉别名 主灯」
FORGET_PATTERN = re.compile(r"^(?:请)?(?:忘记|忘掉|删除记忆)[:：]?(?:别名)?[:：]?(?P<alias>.+)$")


def _norm(value: str) -> str:
    return str(value or "").strip().lower()


#: 单用户偏好条数上限：系统提示会逐条拼接，模型每轮都写一条会把上下文撑爆。工具层与设置页 API 共用这一份，避免两条写入路径各自为政。
MAX_PREFERENCES = 50
#: 单作用域记忆条数上限（含别名）。
MAX_MEMORIES_PER_SCOPE = 200
#: 读缓存的 scope 数上限（纯内存降级时尤其重要：没有 TTL 过期清理之外的第二道闸）。
MAX_CACHED_SCOPES = 256


class AgentMemoryService:
    """长期记忆服务（DB 优先，内存降级）。"""

    def __init__(self, session_factory: Any = None) -> None:
        self._session_factory = session_factory
        #: 纯内存降级：scope → {(kind, key): value}
        self._local: dict[str, dict[tuple[str, str], str]] = {}
        #: scope → (loadedAt, {(kind, key): value})
        self._cache: dict[str, tuple[int, dict[tuple[str, str], str]]] = {}
        self._lock = threading.RLock()

    # 读写
    @_synchronized
    def remember(self, scope: str, alias: str, value: str, kind: str = "alias") -> bool:
        """写入 / 覆盖一条记忆；空值或空 key 返回 False。"""
        scope = str(scope or "").strip() or "anon"
        key = _norm(alias)
        text = str(value or "").strip()
        if len(key) < 2 or not text:
            return False
        if self._session_factory is None:
            scope_items = self._local.setdefault(scope, {})
            scope_items[(kind, key)] = text
            # dict 保持插入顺序：超限就丢最早写入的那一条（与「记住」的语义一致：越新的记忆越重要，旧别名可以靠再记一次恢复）。
            while len(scope_items) > MAX_MEMORIES_PER_SCOPE:
                scope_items.pop(next(iter(scope_items)))
            self._invalidate(scope)
            return True
        try:
            with self._session_factory() as session:
                row = (
                    session.execute(
                        select(AgentMemoryRow).where(
                            AgentMemoryRow.scope == scope,
                            AgentMemoryRow.kind == kind,
                            AgentMemoryRow.memory_key == key,
                        )
                    )
                    .scalars()
                    .first()
                )
                if row is None:
                    session.add(
                        AgentMemoryRow(
                            scope=scope,
                            kind=kind,
                            memory_key=key,
                            value=text,
                            confidence=1.0,
                        )
                    )
                    # 上限必须在**落库分支**也执行：旧实现只在内存降级分支里裁剪，于是「记住我的偏好是…」每换个说法就多一行，最终整份偏好被拼进每一轮 system prompt（成本与上下文双爆）。
                    self._evict_overflow(session, scope, kind)
                else:
                    row.value = text
                    row.confidence = 1.0
                session.commit()
        except Exception as exc:  # pragma: no cover - 真实数据库防御分支
            logger.warning("长期记忆落库失败,退回内存: %s", exc)
            self._local.setdefault(scope, {})[(kind, key)] = text
        self._invalidate(scope)
        return True

    def _evict_overflow(self, session: Any, scope: str, kind: str) -> None:
        """把同一 (scope, kind) 的记忆裁到上限，删最早的若干条。

        偏好单独用 ``MAX_PREFERENCES``（更严），别名/其它用 ``MAX_MEMORIES_PER_SCOPE``。
        按 ``updated_at`` 升序删，保留最新的 —— 与内存分支「越新越重要」的语义一致。
        """
        limit = MAX_PREFERENCES if kind == "preference" else MAX_MEMORIES_PER_SCOPE
        rows = session.execute(
            select(AgentMemoryRow.id)
            .where(AgentMemoryRow.scope == scope, AgentMemoryRow.kind == kind)
            .order_by(AgentMemoryRow.updated_at.asc(), AgentMemoryRow.id.asc())
        ).all()
        overflow = len(rows) - limit
        if overflow <= 0:
            return
        stale_ids = [row[0] for row in rows[:overflow]]
        session.execute(delete(AgentMemoryRow).where(AgentMemoryRow.id.in_(stale_ids)))

    @_synchronized
    def forget(self, scope: str, alias: str, kind: str = "alias") -> bool:
        """删除一条别名 / 偏好。"""
        scope = str(scope or "").strip() or "anon"
        key = _norm(alias)
        removed = self._local.get(scope, {}).pop((kind, key), None) is not None
        if self._session_factory is not None:
            try:
                with self._session_factory() as session:
                    result = session.execute(
                        delete(AgentMemoryRow).where(
                            AgentMemoryRow.scope == scope,
                            AgentMemoryRow.kind == kind,
                            AgentMemoryRow.memory_key == key,
                        )
                    )
                    session.commit()
                    removed = removed or bool(result.rowcount)
            except Exception as exc:  # pragma: no cover
                logger.warning("长期记忆删除失败: %s", exc)
        self._invalidate(scope)
        return removed

    @_synchronized
    def clear(self, scope: str) -> None:
        """清空某个用户的全部长期记忆（「清除记忆」口令）。"""
        scope = str(scope or "").strip() or "anon"
        self._local.pop(scope, None)
        if self._session_factory is not None:
            try:
                with self._session_factory() as session:
                    session.execute(delete(AgentMemoryRow).where(AgentMemoryRow.scope == scope))
                    session.commit()
            except Exception as exc:  # pragma: no cover
                logger.warning("长期记忆清空失败: %s", exc)
        self._invalidate(scope)

    @_synchronized
    def list_memories(self, scope: str) -> list[dict[str, str]]:
        """列出某个用户的全部记忆（供设置页 / API 管理）。"""
        scope = str(scope or "").strip() or "anon"
        items = self._load(scope)
        return [{"kind": kind, "key": key, "value": value} for (kind, key), value in sorted(items.items())]

    # 读取 / 缓存
    @_synchronized
    def _invalidate(self, scope: str) -> None:
        self._cache.pop(scope, None)

    @_synchronized
    def _load(self, scope: str) -> dict[tuple[str, str], str]:
        cached = self._cache.get(scope)
        if cached is not None and now_ms() - cached[0] < CACHE_TTL_MS:
            return cached[1]
        items: dict[tuple[str, str], str] = dict(self._local.get(scope, {}))
        if self._session_factory is not None:
            try:
                with self._session_factory() as session:
                    rows = list(session.execute(select(AgentMemoryRow).where(AgentMemoryRow.scope == scope)).scalars())
            except Exception as exc:  # pragma: no cover
                logger.warning("长期记忆读取失败(使用内存): %s", exc)
                rows = []
            for row in rows:
                items[(row.kind, row.memory_key)] = row.value
        # 缓存按 scope 数封顶：每个 scope 的 items 是一个完整字典，无界缓存等于把长期记忆再存一份。按插入顺序淘汰最早的 scope（TTL 之外的第二道闸）。
        if len(self._cache) >= MAX_CACHED_SCOPES and scope not in self._cache:
            self._cache.pop(next(iter(self._cache)), None)
        self._cache[scope] = (now_ms(), items)
        return items

    @_synchronized
    def alias_map(self, scope: str) -> dict[str, str]:
        """返回 ``{别名: 目标名称}``（仅 alias 类记忆）。"""
        return {key: value for (kind, key), value in self._load(scope).items() if kind == "alias"}

    @_synchronized
    def preference_text(self, scope: str) -> str:
        """拼出用户的偏好补充说明（注入系统提示）。"""
        values = [value for (kind, _key), value in self._load(scope).items() if kind == "preference"]
        return "；".join(values)

    # 异步包装：把同步数据库访问丢到线程池，失败/瞬时异常不污染缓存。
    async def remember_async(self, scope: str, alias: str, value: str, kind: str = "alias") -> bool:
        return await asyncio.to_thread(self.remember, scope, alias, value, kind)

    async def forget_async(self, scope: str, alias: str, kind: str = "alias") -> bool:
        return await asyncio.to_thread(self.forget, scope, alias, kind)

    async def clear_async(self, scope: str) -> None:
        await asyncio.to_thread(self.clear, scope)

    async def list_memories_async(self, scope: str) -> list[dict[str, str]]:
        return await asyncio.to_thread(self.list_memories, scope)

    async def alias_map_async(self, scope: str) -> dict[str, str]:
        return await asyncio.to_thread(self.alias_map, scope)

    async def preference_text_async(self, scope: str) -> str:
        return await asyncio.to_thread(self.preference_text, scope)

    @staticmethod
    def expand(text: str, aliases: dict[str, str]) -> str:
        """按别名长度倒序替换原话（长别名优先，避免「主灯」先吃掉「客厅主灯」）。"""
        out = str(text or "")
        for alias in sorted(aliases, key=len, reverse=True):
            if len(alias) < 2:
                continue
            out = out.replace(alias, aliases[alias])
        return out


def parse_memory_command(text: str) -> tuple[str, str, str] | None:
    """解析「记住 / 忘记」口令，返回 ``(action, alias, value)``。

    action 取 ``alias`` / ``preference`` / ``forget``。
    """
    raw = str(text or "").strip()
    if not raw:
        return None
    match = PREFERENCE_PATTERN.match(raw)
    if match:
        return "preference", f"pref:{_norm(match.group('value'))[:40]}", match.group("value").strip()
    for pattern in REMEMBER_PATTERNS:
        match = pattern.match(raw)
        if match:
            return "alias", match.group("alias").strip(), match.group("target").strip()
    match = FORGET_PATTERN.match(raw)
    if match:
        return "forget", match.group("alias").strip(), ""
    return None


__all__ = ["AgentMemoryService", "parse_memory_command"]
