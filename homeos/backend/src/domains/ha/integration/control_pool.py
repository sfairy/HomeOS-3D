"""设备控制请求的连接复用池。

控制类请求（``call_service``）原本每次调用都新建一个 ``httpx.AsyncClient``，也就是每次
下发指令都要重做一遍 TCP + TLS 握手。设备多、批量下发（一个场景一次点亮几十盏灯）时，
这些握手会明显拖慢交互，也会在 HA 侧堆出大量短连接。

本模块把「控制连接」收敛成按 HA 连接隔离的长连接：同一份连接配置共享一个
``AsyncClient``，由并发上限与保活时间控制资源占用。只服务控制类请求 ——
读取（states / history）与 WebSocket 各有自己的通道，不走这里。
"""

from __future__ import annotations

import asyncio
import ssl
from collections.abc import AsyncGenerator, Callable, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Any

import httpx

CONTROL_MAX_CONNECTIONS = 16
CONTROL_KEEPALIVE_CONNECTIONS = 8
CONTROL_KEEPALIVE_EXPIRY_SECONDS = 30

#: 慢服务（远程学习 / AI 生成 / 固件安装）专用的并发配额。
#:
#: 与普通控制**分开计数**是这一层存在的理由：一个「学习整套遥控器」的请求可以合法地
#: 占用连接几分钟，如果和点灯共用 16 个槽位，几次学习就能让全屋控制排队到超时。
#: 慢服务之间再互相无限制也不好，所以给一个较小的固定配额。
SLOW_SERVICE_MAX_CONCURRENCY = 3


@dataclass(frozen=True)
class HAControlConfiguration:
    """一份控制连接的身份与参数。

    ``connection_id`` 参与等值比较：同一个 HA 实例的两条连接记录（例如局域网地址与
    外网地址各存一条）不能共用同一条长连接，否则授权头与目标地址会串。
    """

    connection_id: str | None
    base_url: str
    access_token: str = field(repr=False)
    verify_tls: bool | ssl.SSLContext = True
    timeout: float = 10
    trust_env: bool = True


class ControlCatalogChanged(Exception):
    """控制请求在等待准入期间，实体目录已经变化。"""

    def __init__(self) -> None:
        super().__init__("Control admission expired before the request was sent.")


@dataclass(frozen=True)
class ControlCatalog:
    """One immutable view of the entity registry for control admission."""

    source: str
    confirmed: frozenset[str] = frozenset()
    unavailable: bool = False
    bindings: Mapping[str, tuple[Any, ...]] | None = None
    session: object = field(default_factory=object, repr=False)
    pending_events: Mapping[str, object] = field(default_factory=dict, repr=False)

    @staticmethod
    def _identity(row: Mapping[str, Any]) -> tuple[Any, Any, Any, Any]:
        return (
            row.get("device_id"),
            row.get("unique_id"),
            row.get("platform"),
            row.get("disabled_by"),
        )

    @staticmethod
    def _expected(entity: Any) -> tuple[Any, Any, Any, None]:
        return (
            getattr(entity, "device_id", None),
            getattr(entity, "unique_id", None),
            getattr(entity, "platform", None),
            None,
        )

    def matches_entry(self, entity: Any, row: Mapping[str, Any]) -> bool:
        return (
            row.get("entity_id") == entity.entity_id
            and "disabled_by" in row
            and self._identity(row) == self._expected(entity)
        )

    def with_registry(
        self,
        rows: list[dict[str, Any]] | None,
        excluded: frozenset[str] = frozenset(),
    ) -> ControlCatalog:
        if rows is None:
            if self.unavailable:
                return self
            return replace(
                self,
                bindings=None,
                confirmed=frozenset(),
                unavailable=True,
            )
        bindings: dict[str, tuple[Any, ...]] = {}
        confirmed: set[str] = set()
        for row in rows:
            key = row.get("entity_id")
            if not key or key in excluded:
                continue
            bindings[key] = (
                self._identity(row),
                row.get("translation_key"),
                row.get("name"),
                row.get("original_name"),
                row.get("icon"),
            )
            if row.get("disabled_by") is None:
                confirmed.add(key)
        if (
            not self.pending_events
            and self.bindings == bindings
            and self.confirmed == confirmed
        ):
            return self
        return replace(
            self,
            bindings=MappingProxyType(bindings),
            confirmed=frozenset(confirmed),
            unavailable=False,
            pending_events={},
        )

    def invalidate(self, *entity_ids: str) -> ControlCatalog:
        affected = {key for key in entity_ids if key}
        stamps = dict(self.pending_events)
        stamps.update(dict.fromkeys(affected, object()))
        return replace(
            self,
            confirmed=self.confirmed - affected,
            pending_events=MappingProxyType(stamps),
        )

    def same_lookup(self, current: ControlCatalog | None, key: str) -> bool:
        return self is current or (
            self.same_session(current)
            and self.bindings is current.bindings
            and self.unavailable == current.unavailable
            and self.pending_events.get(key) is current.pending_events.get(key)
        )

    def same_session(self, current: ControlCatalog | None) -> bool:
        return (
            current is not None
            and self.session is current.session
            and self.source == current.source
        )

    def still_matches(self, current: ControlCatalog | None, entity: Any) -> bool:
        if self.same_lookup(current, entity.entity_id):
            return True
        if not (
            self.same_session(current)
            and current is not None
            and current.bindings is not None
            and current.bindings is not self.bindings
        ):
            return False
        key = entity.entity_id
        identity = self._expected(entity)
        before = (self.bindings or {}).get(key)
        if before and before[0] != identity:
            return False
        if key not in current.bindings:
            # A refreshed list may confirm a pending read, never retarget it.
            return not before and not any(identity)
        return key in current.confirmed and current.bindings[key][0] == identity

    def needs_confirmation(self, entity: Any) -> bool:
        return entity.entity_id not in self.confirmed and bool(
            entity.device_id or entity.unique_id or entity.platform
        )


class HAControlPool:
    """某一代连接配置的 HTTP 传输层；从不重试指令。

    池按「当前活跃连接」解析配置，而不是调用方手里那份可能已经过期的数据库快照 ——
    用户切换地址后，旧协程不该继续拿着旧地址发指令。所有生命周期与准入操作都在
    连接器的事件循环上执行。
    """

    def __init__(
        self,
        configuration: Callable[[], HAControlConfiguration | None],
        *,
        max_connections: int = CONTROL_MAX_CONNECTIONS,
        keepalive_expiry: float = CONTROL_KEEPALIVE_EXPIRY_SECONDS,
        slow_max_concurrency: int = SLOW_SERVICE_MAX_CONCURRENCY,
    ) -> None:
        self._resolve_configuration = configuration
        self._configuration = None
        self._configuration_loaded = False
        self._client: httpx.AsyncClient | None = None
        self._max_connections = max(1, max_connections)
        self._keepalive_expiry = keepalive_expiry
        self._active = 0
        self._capacity_changed = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._close_lock = asyncio.Lock()
        self._loop = None
        self.closed = False
        #: 当前一代连接对应的实体目录准入快照（见 ``ControlCatalog``）。
        self.catalog: ControlCatalog | None = None
        #: 慢服务专用配额（与普通控制分开计数，见 ``SLOW_SERVICE_MAX_CONCURRENCY``）。
        self._slow_slots = asyncio.Semaphore(max(1, slow_max_concurrency))

    def _check_configuration(self, configuration: HAControlConfiguration) -> bool:
        """校验这次租约要用的配置，返回是否需要重建底层连接。

        置灰已失效的池，并保证同一代配置只在同一事件循环上使用。配置不一致时：

        - 调用方手里是**过期**配置（用户刚换了地址/令牌，而当前活跃连接已经不是它）→
          拒绝这次租约，让调用方按新配置重来；
        - 调用方就是**当前**配置，只是池还停留在上一代（内网/外网主备切换，或首次加载后
          端点被重新探测）→ 只要没有在途租约就采纳并重建，避免一次切换就把之后所有
          控制请求永久拒掉。
        """
        if self.closed:
            raise httpx.RequestError("Home Assistant 连接已停止或已切换，请重新操作。")
        loop = asyncio.get_running_loop()
        if self._loop is not None and self._loop is not loop:
            raise httpx.RequestError("Home Assistant 控制连接不属于当前运行环境。")
        self._loop = loop
        if not self._configuration_loaded:
            self._configuration = self._resolve_configuration()
            self._configuration_loaded = True
        if configuration == self._configuration:
            return False
        current = self._resolve_configuration()
        if configuration != current:
            # 调用方拿的是已经作废的配置：拒绝，让它重新解析当前活跃连接。
            raise httpx.RequestError("Home Assistant 连接配置已变化，请重新操作。")
        if self._active > 0:
            # 还有在途请求在用旧传输，此时换掉会掐断它们；让这次租约重试。
            raise httpx.RequestError("Home Assistant 连接正在切换，请重新操作。")
        self._configuration = current
        return True

    async def _discard_client(self) -> None:
        """丢弃当前传输（只在没有在途租约时调用，见 :meth:`_check_configuration`）。"""
        client = self._client
        self._client = None
        if client is None:
            return
        try:
            await client.aclose()
        except Exception:  # 连接池回收失败无处可退（对端多半已断）
            pass

    @asynccontextmanager
    async def lease(
        self,
        configuration: HAControlConfiguration,
        *,
        after_wait: Callable[[], Any] | None = None,
        slow: bool = False,
    ) -> AsyncGenerator[httpx.AsyncClient]:
        """借出一条控制连接；并发超上限时排队等待，超时抛 ``httpx.PoolTimeout``。

        ``slow=True`` 时额外占用慢服务配额（见 :data:`SLOW_SERVICE_MAX_CONCURRENCY`）：
        慢服务既不能占满普通控制的槽位，也不能彼此无限制地并发。``slow`` 只是一个
        额外的准入层，传输仍然是同一条长连接（重建/切换逻辑不分叉）。
        """
        if slow:
            await self._slow_slots.acquire()
        try:
            async with self._lease(configuration, after_wait=after_wait) as client:
                yield client
        finally:
            if slow:
                self._slow_slots.release()

    async def _run_after_wait(self, callback: Callable[[], Any] | None) -> None:
        if callback is None:
            return
        result = callback()
        if asyncio.iscoroutine(result):
            await result

    @asynccontextmanager
    async def _lease(
        self,
        configuration: HAControlConfiguration,
        *,
        after_wait: Callable[[], Any] | None = None,
    ) -> AsyncGenerator[httpx.AsyncClient]:
        rebuild = False
        catalog = self.catalog
        waited = False
        try:
            async with asyncio.timeout(configuration.timeout):
                while True:
                    if self._check_configuration(configuration):
                        rebuild = True
                    if catalog is not self.catalog and after_wait is None:
                        raise ControlCatalogChanged()
                    if self._active < self._max_connections:
                        self._active += 1
                        self._idle.clear()
                        break
                    waited = True
                    # 先清再等：避免刚判断完就漏掉释放通知。
                    self._capacity_changed.clear()
                    await self._capacity_changed.wait()
        except TimeoutError as error:
            raise httpx.PoolTimeout("Home Assistant 控制请求等待连接超时。") from error
        # 等待过容量时，发送前让调用方重新确认控制准入仍然有效。
        if waited and after_wait is not None:
            try:
                await self._run_after_wait(after_wait)
            except BaseException:
                self._active -= 1
                self._capacity_changed.set()
                if self._active == 0:
                    self._idle.set()
                raise

        try:
            if rebuild:
                await self._discard_client()
            client = self._client
            if client is None:
                client = httpx.AsyncClient(
                    verify=configuration.verify_tls,
                    timeout=configuration.timeout,
                    headers={
                        "Authorization": f"Bearer {configuration.access_token}",
                        "Content-Type": "application/json",
                    },
                    trust_env=configuration.trust_env,
                    limits=httpx.Limits(
                        max_connections=self._max_connections,
                        max_keepalive_connections=min(self._max_connections, CONTROL_KEEPALIVE_CONNECTIONS),
                        keepalive_expiry=self._keepalive_expiry,
                    ),
                )
                self._client = client
            yield client
        finally:
            self._active -= 1
            self._capacity_changed.set()
            if self._active == 0:
                self._idle.set()

    def invalidate(self) -> None:
        """先关门再等收尾：让排队中的指令立刻失败，而不是排在即将关闭的池后面干等。"""
        self.closed = True
        self._capacity_changed.set()

    async def aclose(self) -> None:
        """等所有在途租约归还后关掉底层连接。"""
        self.invalidate()
        async with self._close_lock:
            if self._client is None:
                return
            timeout = self._configuration.timeout if self._configuration else 10
            try:
                async with asyncio.timeout(timeout):
                    await self._idle.wait()
            except TimeoutError:
                # 有请求卡住不还，也不能无限等：直接关连接，让它们的重试路径接手。
                pass
            finally:
                await self._client.aclose()
                self._client = None
