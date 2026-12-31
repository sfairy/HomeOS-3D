"""Home Assistant 的底层访问客户端（REST + WebSocket）。"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import ssl
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote

import httpx

from .client_control import (
    GENERATED_IMAGE_MAX_BYTES,  # noqa: F401  # pyright: ignore[reportUnusedImport]  # re-export 保持旧导入面
    GENERATED_IMAGE_PREFIXES,  # noqa: F401  # pyright: ignore[reportUnusedImport]
    GENERATED_IMAGE_TYPES,  # noqa: F401  # pyright: ignore[reportUnusedImport]
    RESPONSE_SERVICES,
    WEBSOCKET_OPERATIONS,
    _response_reports_unavailable,
    extended_service_timeout,
    inline_generated_image,
)
from .connection_diagnostics import endpoint_failure_reason
from .connection_target import (  # noqa: F401  # pyright: ignore[reportUnusedImport]  # re-export 保持旧导入面
    bypass_environment_proxy,
    is_ipv6_literal,
    normalize_base_url,
    websocket_url,
)
from .control_pool import ControlCatalogChanged, HAControlConfiguration, HAControlPool
from .exceptions import HAAuthError, HAClientError, HAProtocolError
from .http_pool import HAHttpClientPool, HAHttpConfiguration
from .service_retry import (
    SLOW_SERVICE_TIMEOUT,  # noqa: F401  # pyright: ignore[reportUnusedImport]  # re-export 保持旧导入面
    _service_call_retry_safe,
    fetch_all_states_single_flight,
    is_slow_service,
    remote_learning_timeout,
)
from .....platform.home_assistant import errors as ha_errors


def _websockets():
    """延迟导入 ``websockets`` 并确保连接丢失兜底已安装（见 ``websockets_compat``）。

    REST-only 部署根本用不到它，模块级 import 会把约 20ms 导入链算进每次冷启动。
    异常元组里的调用只在异常真正抛出时才求值，首次之后就是 ``sys.modules`` 命中。
    """
    from .....platform.http.websockets_compat import guarded_websockets

    return guarded_websockets()


#: 必须挂在 ``homeos`` 树下：主应用控制台 handler 只装在 ``homeos.*``，用 ``__name__`` 得到 ``api.*`` 会冒到无 handler 的 root 走 ``logging.lastResort``。
LOGGER = logging.getLogger("homeos.ha_rest")


@dataclass(slots=True)
class StateBatch:
    """批量状态读取结果：区分成功、明确不存在（404）与传输失败。"""

    states: list[dict[str, Any]] = field(default_factory=list)
    missing: set[str] = field(default_factory=set)
    failed: set[str] = field(default_factory=set)


@dataclass(slots=True)
class HASnapshot:
    """一次全量对账所需的全部 HA 侧数据。

    注册表字段 None 与 [] 区分语义：None 表示没取到（跳过标记缺失），
    [] 是权威空结果，避免把整个目录误判为已删除。
    """

    config: dict[str, Any]
    states: list[dict[str, Any]]
    entities: list[dict[str, Any]] | None
    devices: list[dict[str, Any]] | None
    areas: list[dict[str, Any]] | None
    services: list[dict[str, Any]] | None


#: 慢服务超时与远程学习超时统一在 ``service_timeouts`` 里（含上限封顶）。
_remote_learning_timeout = remote_learning_timeout


class IncompleteStateSnapshot(HAClientError):
    """Valid observations may repair state, but cannot authorize a catalog sweep."""

    def __init__(self, valid: list[dict[str, Any]]) -> None:
        super().__init__("Home Assistant 返回了不完整的状态快照，已暂停更新实体目录。")
        self.valid = valid


@dataclass
class ControlDeadline:
    """单次控制请求的发送截止时间：排队或建连过久时不再继续下发。"""

    expires: float
    dispatched: bool = False

    def remaining(self) -> float:
        seconds = self.expires - time.monotonic()
        if seconds <= 0:
            raise TimeoutError
        return seconds

    def begin_send(self) -> None:
        self.remaining()
        self.dispatched = True


class HAClient:
    def __init__(
        self,
        base_url: str,
        access_token: str,
        verify_tls: bool = True,
        timeout: float = 10,
        websocket_max_size_bytes: int = 67108864,
        *,
        control_pool: HAControlPool | None = None,
        control_connection_id: str | None = None,
        http_pool: HAHttpClientPool | None = None,
        ws_ping_interval: float | None = None,
        ws_ping_timeout: float | None = None,
        use_subscribe_entities: bool = False,
        subscribe_entities_shadow: bool = False,
        states_snapshot_registry: dict[str, Any] | None = None,
    ) -> None:
        self.base_url = normalize_base_url(base_url)
        self.access_token = access_token
        self.verify_tls = verify_tls
        self.timeout = timeout
        self.websocket_max_size_bytes = max(int(websocket_max_size_bytes), 8388608)
        self._bypass_environment_proxy = bypass_environment_proxy(self.base_url)
        # WebSocket 应用层心跳（秒），由 haConnector 高级参数注入（wsPingIntervalMs / wsPongTimeoutMs，见 HAConnectorService.client_for）。None 表示沿用 websockets 库默认（20s / 20s）。
        self.ws_ping_interval = ws_ping_interval
        self.ws_ping_timeout = ws_ping_timeout
        # ``subscribe_entities`` 压缩协议（haConnector.useSubscribeEntities）：关闭时沿用 subscribe_events(state_changed)，这是可回滚的 feature flag。
        self.use_subscribe_entities = bool(use_subscribe_entities)
        #: 诊断期影子对比：额外订阅 state_changed，仅用于校验压缩解码，不参与下游派发。
        self.subscribe_entities_shadow = bool(subscribe_entities_shadow)
        #: ``/api/states`` 全量拉取的「单飞」登记表。必须由连接器跨实例共享：每次 ``client_for`` 都新建本对象，挂在实例上等于没有合并。
        self._states_snapshot_registry = states_snapshot_registry
        # control_pool 非空时，控制类请求（调服务）走共享连接池，由 HAControlPool 决定是否复用已有连接、何时淘汰；缺省 None 表示每次新建（测试与一次性脚本的用法）。
        self._control_pool = control_pool
        # 连接池按「连接」隔离：同一个 HA 实例的两条连接记录不能共用同一条长连接。
        self._control_connection_id = control_connection_id
        # http_pool 非空时，读取类请求（探测 / 状态 / 历史）复用共享 client（keep-alive）；缺省 None 表示每次新建，保持测试与一次性脚本的既有语义。
        self._http_pool = http_pool
        #: 单次控制请求的总截止时间（由 API 入口按请求预算注入）；None 表示不限制。
        self.control_deadline: ControlDeadline | None = None
        #: 等待连接池容量后、真正发送前的控制准入复核回调（由 API 入口注入）。
        self.after_control_wait: Callable[[], Awaitable[None] | None] | None = None

    @property
    def headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.access_token}",
            "Content-Type": "application/json",
        }

    @property
    def http_configuration(self) -> HAHttpConfiguration:
        """读取类请求的共享池租约参数（令牌走请求头，不进池键）。"""
        return HAHttpConfiguration(
            verify_tls=self.verify_tls,
            trust_env=not self._bypass_environment_proxy,
        )

    @asynccontextmanager
    async def _http_client(self) -> AsyncGenerator[httpx.AsyncClient]:
        """读取类请求的客户端来源：有池走池（keep-alive 复用），无池每次新建。

        池里的 client 只固定传输参数（TLS / 代理 / 连接数上限），因此 ``headers`` 与
        ``timeout`` 必须逐请求传 —— 一次性客户端路径也照此写，两条路径的语义才一致。
        """
        if self._http_pool is not None:
            async with self._http_pool.lease(self.http_configuration) as client:
                yield client
            return
        async with httpx.AsyncClient(
            verify=self.verify_tls,
            timeout=self.timeout,
            headers=self.headers,
            trust_env=not self._bypass_environment_proxy,
        ) as client:
            yield client

    async def request_config_api(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        *,
        timeout_ms: int = 10_000,
    ) -> Any:
        """调用 HA 的配置类 REST 端点（``/api/config/...``），返回解析后的 JSON。

        只用于「写入 HA 自动化」这类需要服务端管理员令牌的配置操作：前端不持有 HA 令牌，
        也不该把一个任意 URL 的代理暴露出去，所以入口固定在本方法、路径由调用方给出常量。
        """
        url = f"{self.base_url}{path}"
        try:
            async with self._http_client() as client:
                response = await client.request(
                    method.upper(),
                    url,
                    headers=self.headers,
                    json=payload,
                    timeout=max(int(timeout_ms), 1) / 1000,
                )
                response.raise_for_status()
                if not response.content:
                    return None
                try:
                    return response.json()
                except ValueError:
                    LOGGER.debug("配置接口返回了非 JSON 响应：%s %s", method, path)
                    return None
        except httpx.HTTPStatusError as error:
            detail = error.response.text[:300] if error.response is not None else ""
            raise HAClientError(
                f"Home Assistant 拒绝了配置写入（HTTP {error.response.status_code}）：{detail}"
            ) from error
        except httpx.HTTPError as error:
            raise HAClientError(f"无法连接 Home Assistant：{error}") from error

    async def test_connection(self, *, include_temperature_unit: bool = False) -> dict[str, Any]:
        try:
            async with self._http_client() as client:
                response = await client.get(
                    f"{self.base_url}/api/config",
                    headers=self.headers,
                    timeout=self.timeout,
                )
                response.raise_for_status()
                try:
                    config = response.json()
                except ValueError as error:
                    raise HAClientError(
                        "该地址返回了网页或无效数据，请填写 Home Assistant 服务地址，并检查反向代理登录限制。"
                    ) from error
                if not isinstance(config, dict) or not config.get("version"):
                    raise HAClientError(ha_errors.address_not_home_assistant())
        except httpx.HTTPStatusError as error:
            if error.response.status_code in {401, 403}:
                raise HAAuthError(ha_errors.token_invalid()) from error
            raise HAClientError(ha_errors.http_status(error.response.status_code)) from error
        except (httpx.HTTPError, ValueError) as error:
            raise HAClientError(ha_errors.unreachable(error)) from error
        return {
            "version": str(config.get("version", "")),
            "locationName": str(config.get("location_name", "Home Assistant")),
            "timeZone": str(config.get("time_zone", "")),
            **(
                {"temperatureUnit": (config.get("unit_system") or {}).get("temperature")}
                if include_temperature_unit
                else {}
            ),
        }

    async def fetch_states(
        self,
        entity_ids: set[str] | list[str] | tuple[str, ...],
    ) -> list[dict[str, Any]]:
        """兼容入口：返回成功读取的状态列表（细节见 :meth:`fetch_state_batch`）。"""
        batch = await self.fetch_state_batch(entity_ids)
        return batch.states

    async def fetch_state_batch(
        self,
        entity_ids: set[str] | list[str] | tuple[str, ...],
    ) -> StateBatch:
        """批量拉取实体状态（逐实体容错），并区分 404 与传输失败。

        单个实体拉取失败（读超时 / 5xx / 瞬时网络错误）只记日志并跳过该实体，**不再让异常冒泡**。

        为什么必须逐实体容错：调用方 ``HAConnectionService.ensure_entity_states`` 处在实时推送
        链路上（``api/ha.py`` 的 ``send_updates``）。一次针对单个实体的 ReadTimeout 经
        ``asyncio.gather`` 冒泡后，会把整条 runtime WebSocket 拆掉 —— 客户端重连、**全部**实体的
        推送都断掉；而真正损失的只是那一个实体的一次刷新，下一轮重试或 HA 的事件推送都会补上。
        ``asyncio.gather`` 默认在首个异常处短路，其余并发请求的返回值一并被丢弃，因此这里显式用
        ``return_exceptions=True`` 收集，再逐条判定。

        注：实体已不存在（404）返回 ``None`` 并跳过，与失败同样不产生异常。
        """
        requested = sorted({str(value) for value in entity_ids if str(value)})
        if not requested:
            return StateBatch()
        wanted = set(requested)
        # 批量路径：一次 GET /api/states，再本地过滤。实体较多时显著减少 HA 往返。
        if len(requested) >= 4:
            try:
                payload = await fetch_all_states_single_flight(
                    self,
                    lambda: HAAuthError(ha_errors.token_invalid()),
                    registry=self._states_snapshot_registry,
                )
                if isinstance(payload, list):
                    states = [
                        item
                        for item in payload
                        if isinstance(item, dict) and str(item.get("entity_id") or "") in wanted
                    ]
                    found = {str(item.get("entity_id") or "") for item in states}
                    return StateBatch(states=states, missing=wanted - found)
            except HAClientError:
                raise
            except (httpx.HTTPError, ValueError) as error:
                # 回退成功时没有用户可操作的信息；真失败会在下面聚合成一行 WARNING。
                LOGGER.debug("批量拉取 /api/states 失败，回退逐实体：%s", error)

        semaphore = asyncio.Semaphore(8)
        async with self._http_client() as client:

            async def fetch_one(entity_id: str) -> dict[str, Any] | None:
                """拉取单个实体的状态；实体已不存在时返回 None 而不是抛错。"""
                async with semaphore:
                    try:
                        response = await client.get(
                            f"{self.base_url}/api/states/{quote(entity_id, safe='')}",
                            headers=self.headers,
                            timeout=self.timeout,
                        )
                        if response.status_code == 404:
                            return None
                        response.raise_for_status()
                        payload = response.json()
                    except httpx.HTTPStatusError as error:
                        if error.response.status_code in {401, 403}:
                            raise HAAuthError(ha_errors.token_invalid()) from error
                        raise HAClientError(ha_errors.http_status(error.response.status_code)) from error
                    except (httpx.HTTPError, ValueError) as error:
                        raise HAClientError(ha_errors.entity_fetch_failed(entity_id, error)) from error
                    return payload if isinstance(payload, dict) else None

            results = await asyncio.gather(
                *(fetch_one(entity_id) for entity_id in requested),
                return_exceptions=True,
            )

        states: list[dict[str, Any]] = []
        missing: set[str] = set()
        failed: list[tuple[str, BaseException]] = []
        for entity_id, result in zip(requested, results, strict=True):
            if isinstance(result, BaseException):
                failed.append((entity_id, result))
                continue
            if result is None:
                missing.add(entity_id)
            else:
                states.append(result)
        if failed:
            # 逐实体刷 WARNING 会在大批量实体时刷满控制台（一次 400 条），这里压成一行：列前三个实体 + 总数 + 一句原因，逐实体明细留在 DEBUG。
            causes = {reason.__cause__ or reason for _, reason in failed}
            detail = endpoint_failure_reason(next(iter(causes))) if len(causes) == 1 else "原因不一，详见 DEBUG 日志"
            sample = "、".join(entity_id for entity_id, _ in failed[:3])
            count = f" 等 {len(failed)} 个实体" if len(failed) > 3 else ""
            LOGGER.warning("拉取 Home Assistant 实体状态失败，已跳过%s%s（%s）", sample, count, detail)
            for entity_id, reason in failed:
                LOGGER.debug("实体状态拉取失败：%s（%s）", entity_id, reason)
        return StateBatch(states=states, missing=missing, failed={entity_id for entity_id, _ in failed})

    def _ssl_context(self):
        if not websocket_url(self.base_url).startswith("wss://"):
            return None
        # verify_tls=False 是用户在高级设置中针对自签名证书的显式选择，默认路径使用 create_default_context。
        return ssl.create_default_context() if self.verify_tls else ssl._create_unverified_context()  # noqa: S323

    async def _authenticate(self, websocket) -> None:
        try:
            required = json.loads(await websocket.recv())
            if not isinstance(required, dict) or required.get("type") != "auth_required":
                raise HAProtocolError("Home Assistant WebSocket 未返回鉴权请求。")
            await websocket.send(
                json.dumps(
                    {
                        "type": "auth",
                        "access_token": self.access_token,
                    }
                )
            )
            result = json.loads(await websocket.recv())
        except (json.JSONDecodeError, _websockets().WebSocketException) as error:
            raise HAClientError(f"Home Assistant WebSocket 鉴权失败：{error}") from error
        if not isinstance(result, dict) or result.get("type") != "auth_ok":
            raise HAAuthError(ha_errors.websocket_token_invalid())

    async def connect_websocket(self):
        try:
            websocket = await _websockets().connect(
                websocket_url(self.base_url),
                ssl=self._ssl_context(),
                proxy=None if self._bypass_environment_proxy else True,
                open_timeout=self.timeout,
                ping_interval=20 if self.ws_ping_interval is None else self.ws_ping_interval,
                ping_timeout=20 if self.ws_ping_timeout is None else self.ws_ping_timeout,
                max_size=self.websocket_max_size_bytes,
                max_queue=4,
            )
        except ImportError as error:
            # 命中 SOCKS 代理但环境缺 python-socks（见 bypass_environment_proxy 的说明）。
            raise HAClientError(
                "当前环境通过 SOCKS 代理连接 Home Assistant，但缺少 python-socks 依赖；内网地址应直连，请检查代理设置。"
            ) from error
        except (OSError, TimeoutError, _websockets().WebSocketException) as error:
            if "message too big" in str(error).lower() or "1009" in str(error):
                maximum_mb = self.websocket_max_size_bytes // 1048576
                raise HAProtocolError(
                    f"Home Assistant 返回的单条数据超过 {maximum_mb} MB，"
                    "请提高 APP_HA_WEBSOCKET_MAX_SIZE_BYTES 或减少异常庞大的实体属性。"
                ) from error
            raise HAClientError(f"无法建立 Home Assistant WebSocket：{error}") from error

        try:
            async with asyncio.timeout(self.timeout):
                await self._authenticate(websocket)
        except BaseException:
            await websocket.close()
            raise
        return websocket

    async def command(self, websocket, message_id: int, command_type: str, **payload) -> Any:
        await websocket.send(json.dumps({"id": message_id, "type": command_type, **payload}))
        try:
            async with asyncio.timeout(self.timeout):
                return await self._read_command_result(websocket, message_id, command_type)
        except TimeoutError as error:
            # 反代/HA 挂住时 recv 会一直不返回；与 _call_websocket_operation 保持同一超时口径。
            raise HAClientError(f"Home Assistant 命令 {command_type} 超时（{self.timeout:g}s）。") from error

    async def _read_command_result(self, websocket, message_id: int, command_type: str) -> Any:
        while True:
            try:
                message = json.loads(await websocket.recv())
            except _websockets().WebSocketException as error:
                if (
                    getattr(error, "code", None) == 1009
                    or "message too big" in str(error).lower()
                    or "1009" in str(error)
                ):
                    maximum_mb = self.websocket_max_size_bytes // 1048576
                    raise HAProtocolError(
                        f"Home Assistant 命令 {command_type} 返回的单条数据超过 {maximum_mb} MB，"
                        "请提高 APP_HA_WEBSOCKET_MAX_SIZE_BYTES 或减少异常庞大的实体属性。"
                    ) from error
                raise HAClientError(f"Home Assistant 命令 {command_type} 连接中断：{error}") from error
            except (TypeError, ValueError) as error:
                # 非 JSON 帧：按「连接层故障」处理（一行摘要 + 重连可恢复），不要落进「未预期异常」分支打一份与真实原因无关的堆栈。
                raise HAClientError(f"Home Assistant 命令 {command_type} 返回了非法 JSON：{error}") from error
            if message.get("id") != message_id:
                continue
            if message.get("type") != "result" or not message.get("success"):
                error = message.get("error") or {}
                raise HAClientError(str(error.get("message") or f"HA 命令 {command_type} 执行失败。"))
            return message.get("result")

    @staticmethod
    async def subscribe_events(
        websocket,
        event_types: tuple[str, ...],
        start_id: int = 100,
        required_event_types: set[str] | None = None,
        timeout: float | None = None,
    ) -> list[dict[str, Any]]:
        """订阅若干事件类型，返回握手期间已经推过来的事件。

        ``timeout``：等 HA 回 ``result`` 的超时。反代挂住 WebSocket 时
        ``recv`` 会一直不返回，调用方会卡在「连接中」而不报错 —— 给了超时就能变成
        一条明确的失败原因，让重连逻辑接手。
        """
        try:
            async with asyncio.timeout(timeout):
                return await HAClient._subscribe_events(websocket, event_types, start_id, required_event_types)
        except TimeoutError as error:
            raise HAClientError("Home Assistant 实时状态订阅确认超时。") from error

    @staticmethod
    async def _subscribe_events(
        websocket,
        event_types: tuple[str, ...],
        start_id: int,
        required_event_types: set[str] | None,
    ) -> list[dict[str, Any]]:
        required = required_event_types if required_event_types is not None else set(event_types)
        pending = {}
        for message_id, event_type in enumerate(event_types, start=start_id):
            pending[message_id] = event_type
            await websocket.send(
                json.dumps(
                    {
                        "id": message_id,
                        "type": "subscribe_events",
                        "event_type": event_type,
                    }
                )
            )
        buffered_events = []
        while pending:
            try:
                message = json.loads(await websocket.recv())
            except (TypeError, ValueError) as error:
                raise HAClientError(f"订阅 HA 事件时收到非法 JSON：{error}") from error
            if message.get("type") == "event":
                buffered_events.append(message)
                continue
            message_id = message.get("id")
            if message_id not in pending:
                continue
            event_type = pending.pop(message_id)
            if message.get("type") != "result" or not message.get("success"):
                if event_type not in required:
                    continue
                error = message.get("error") or {}
                raise HAClientError(str(error.get("message") or f"订阅 HA 事件 {event_type} 失败。"))
        return buffered_events

    async def subscribe_entities(
        self,
        websocket,
        start_id: int = 200,
        timeout: float | None = None,
    ) -> list[dict[str, Any]]:
        """订阅压缩状态流（``subscribe_entities``）。

        返回握手期间读到的其它事件（例如同时订阅的注册表事件），交给调用方按原路径分派；
        首帧全量 ``a`` 事件会正常落在后续的 ``recv`` 循环里。

        协议细节：HA 先回 ``result``，紧接着在同一回调里推送首帧全量状态，
        因此这里只需要等到 ``result``；把期间读到的 ``event`` 消息一并带回即可。

        ``timeout``：等 ``result`` 的超时，与 ``subscribe_events`` 同一口径。
        反代把 WebSocket 挂住时 ``recv`` 不会返回；不给超时就会永远停在「连接中」，
        既不报错也不进入重连循环。
        """
        try:
            async with asyncio.timeout(timeout):
                return await HAClient._subscribe_entities(websocket, start_id)
        except TimeoutError as error:
            raise HAClientError("Home Assistant 压缩状态流订阅确认超时。") from error

    @staticmethod
    async def _subscribe_entities(websocket, start_id: int) -> list[dict[str, Any]]:
        message_id = start_id
        await websocket.send(json.dumps({"id": message_id, "type": "subscribe_entities"}))
        buffered_events: list[dict[str, Any]] = []
        while True:
            try:
                message = json.loads(await websocket.recv())
            except _websockets().WebSocketException as error:
                raise HAClientError(f"订阅 HA 压缩状态流中断：{error}") from error
            except (TypeError, ValueError) as error:
                raise HAProtocolError("订阅 HA 压缩状态流时收到非法 JSON。") from error
            if not isinstance(message, dict):
                continue
            if message.get("type") == "event":
                buffered_events.append(message)
                continue
            if message.get("id") != message_id:
                continue
            if message.get("type") != "result" or not message.get("success"):
                error = message.get("error") or {}
                raise HAClientError(str(error.get("message") or "订阅 HA 压缩状态流失败。"))
            return buffered_events

    async def fetch_all_states(self) -> list[dict[str, Any]]:
        websocket = await self.connect_websocket()
        try:
            states = await self.command(websocket, 1, "get_states")
            return [item for item in (states or []) if isinstance(item, dict)]
        finally:
            await websocket.close()

    async def fetch_snapshot(
        self,
        *,
        on_states: Callable[[list[dict[str, Any]]], Any] | None = None,
    ) -> HASnapshot:
        websocket = await self.connect_websocket()
        try:
            states = await self.command(websocket, 1, "get_states")
            if not isinstance(states, list):
                raise HAClientError("Home Assistant 返回了无效的实体状态快照。")
            valid = [
                row
                for row in states
                if isinstance(row, dict)
                and isinstance(row.get("entity_id"), str)
                and bool(row.get("entity_id"))
                and isinstance(str(row.get("state")), str)
                and isinstance(row.get("attributes", {}), dict)
            ]
            if on_states is not None and (valid or not states):
                result = on_states(valid)
                if inspect.isawaitable(result):
                    await result
            if len(valid) != len(states):
                raise IncompleteStateSnapshot(valid)
            entities, devices, areas = await self._read_registries(websocket)
        finally:
            await websocket.close()
        config = await self.test_connection()
        return HASnapshot(
            config=config,
            states=list(states),
            entities=entities,
            devices=devices,
            areas=areas,
            services=None,
        )

    async def _read_registries(
        self,
        websocket,
    ) -> tuple[
        list[dict[str, Any]] | None,
        list[dict[str, Any]] | None,
        list[dict[str, Any]] | None,
    ]:
        results: list[Any] = []
        for message_id, command_type in (
            (2, "config/entity_registry/list"),
            (3, "config/device_registry/list"),
            (4, "config/area_registry/list"),
        ):
            try:
                results.append(await self.command(websocket, message_id, command_type))
            except HAClientError:
                results.append(None)
        entities, devices, areas = results
        return (
            list(entities or []) if entities is not None else None,
            list(devices or []) if devices is not None else None,
            list(areas or []) if areas is not None else None,
        )

    async def fetch_registry_entry(self, entity_id: str) -> dict[str, Any] | None:
        websocket = await self.connect_websocket()
        try:
            result = await self.command(
                websocket,
                1,
                "config/entity_registry/get",
                entity_id=entity_id,
            )
        finally:
            await websocket.close()
        return result if isinstance(result, dict) else None

    async def fetch_registries(
        self,
    ) -> tuple[
        list[dict[str, Any]] | None,
        list[dict[str, Any]] | None,
        list[dict[str, Any]] | None,
    ]:
        websocket = await self.connect_websocket()
        try:
            return await self._read_registries(websocket)
        finally:
            await websocket.close()

    async def fetch_entity_translations(
        self,
        integrations: set[str] | list[str] | tuple[str, ...],
        language: str = "zh-Hans",
    ) -> dict[str, str]:
        requested = sorted({str(item).strip() for item in integrations if str(item).strip()})
        websocket = await self.connect_websocket()
        resources = {}
        try:
            try:
                component_result = await self.command(
                    websocket,
                    1,
                    "frontend/get_translations",
                    language=language,
                    category="entity_component",
                )
            except HAClientError:
                component_result = {}
            component_payload = (
                component_result.get("resources", component_result) if isinstance(component_result, dict) else {}
            )
            for key, value in component_payload.items():
                if isinstance(key, str) and isinstance(value, str):
                    resources[key] = value
            for message_id, integration in enumerate(requested, start=2):
                try:
                    result = await self.command(
                        websocket,
                        message_id,
                        "frontend/get_translations",
                        language=language,
                        category="entity",
                        integration=integration,
                    )
                except HAClientError:
                    continue
                payload = result.get("resources", result) if isinstance(result, dict) else {}
                for key, value in payload.items():
                    if isinstance(key, str) and isinstance(value, str):
                        resources[key] = value
        finally:
            await websocket.close()
        return resources

    @property
    def control_configuration(self) -> HAControlConfiguration:
        """本客户端对应的连接池租约参数（由 ``HAControlPool`` 消费）。"""
        return HAControlConfiguration(
            connection_id=self._control_connection_id,
            base_url=self.base_url,
            access_token=self.access_token,
            verify_tls=self.verify_tls,
            timeout=self.timeout,
            trust_env=not self._bypass_environment_proxy,
        )

    @asynccontextmanager
    async def _control_http_client(self, *, slow: bool = False) -> AsyncGenerator[httpx.AsyncClient]:
        """控制类请求的 httpx 客户端来源：有池走池，无池每次新建。

        ``slow=True`` 让连接池额外占用慢服务配额（见 ``HAControlPool.lease``）。
        """
        if self._control_pool is not None:
            async with self._control_pool.lease(
                self.control_configuration,
                after_wait=self.after_control_wait,
                slow=slow,
            ) as client:
                yield client
            return
        async with httpx.AsyncClient(
            verify=self.verify_tls,
            timeout=self.timeout,
            headers=self.headers,
            trust_env=not self._bypass_environment_proxy,
        ) as client:
            yield client

    async def call_service(
        self,
        domain: str,
        service: str,
        entity_id: str,
        data: dict[str, Any],
        return_response: bool = False,
        timeout_ms: int | None = None,
    ) -> Any:
        """调用 HA 服务（开灯、设温度、执行脚本等）。

        ``entity_id`` 在展开之后覆盖：强制以本参数为准，防止 ``data`` 里夹带另一个实体。

        ``return_response`` 供**只返回响应型**服务使用（如 ``weather.get_forecasts``）：
        HA 要求以 ``?return_response`` 查询参数发起，缺失时直接回 HTTP 400。注意它必须是
        查询参数而非 body 字段，否则会被当成 service_data 的多余键而校验失败。
        调用方显式传 ``True`` 与 ``RESPONSE_SERVICES`` 名册是**或**关系：名册只是省事的
        默认值，第三方集成注册的服务不在名册里，过去显式传 ``True`` 会被静默忽略、
        请求照样 400。

        还兜住三类"非标准 REST"的服务：

        - **WS 命令**（``WEBSOCKET_OPERATIONS``）：日历删除/更新、待办移动、更新说明、
          媒体搜索、语音引擎列表；
        - **慢服务**（AI 生成 / 语音提问 / 固件安装）：超时放大到 ``SLOW_SERVICE_TIMEOUT``；
        - **``ai_task.generate_image``**：HA 只回一个相对 URL，图片本体要再取一次并按
          ``data:`` URL 塞回 ``service_response["image"]``（4 MiB 上限，防误把大文件塞进前端）。
        """
        operation = WEBSOCKET_OPERATIONS.get((domain, service))
        if operation is not None:
            return await self._call_websocket_operation(operation, domain, service, entity_id, data)
        if (domain, service) == ("calendar", "list_events"):
            # 日历查询在 HA 里是 REST 端点（``/api/calendars/<entity>``），不是服务。
            async with self._control_http_client() as client:
                if self.control_deadline is not None:
                    self.control_deadline.begin_send()
                response = await client.get(f"{self.base_url}/api/calendars/{entity_id}", params=data)
                response.raise_for_status()
                return response.json()
        payload = {**data}
        # ``conversation.process`` 认的是 ``agent_id`` 而不是 ``entity_id``。
        payload["agent_id" if domain == "conversation" else "entity_id"] = entity_id
        suffix = "?return_response" if return_response or (domain, service) in RESPONSE_SERVICES else ""
        url = f"{self.base_url}/api/services/{domain}/{service}{suffix}"
        extended = extended_service_timeout(domain, service, data)
        if timeout_ms is not None and timeout_ms > 0:
            timeout: float = max(timeout_ms / 1000.0, 1.0)
        else:
            timeout = extended if extended is not None else self.timeout
        # 重试循环里 ``result`` 只在成功分支赋值；用显式标记让「循环结束但没赋值」成为可判定的失败路径（静态检查也能看到），而不是疑似未绑定变量。
        result: Any = None
        assigned = False
        try:
            # 安全重试一次：连接池复用到「对端已关闭」的 keep-alive 时，httpcore 会在读响应阶段抛 RemoteProtocolError —— 用户看到的就是「闲置一段时间后第一次点击失败」。这类失败**可能**已经把请求写出去了，所以只对 HA 层面幂等的服务重试（toggle / play_pause 这类动作型服务绝不重放）。
            for attempt in range(2):
                try:
                    async with self._control_http_client(slow=is_slow_service(domain, service)) as client:
                        if self.control_deadline is not None:
                            self.control_deadline.begin_send()
                        response = await client.post(url, json=payload, timeout=timeout)
                        response.raise_for_status()
                        result = response.json()
                        if (domain, service) == ("ai_task", "generate_image"):
                            result = await self._inline_generated_image(client, result)
                        assigned = True
                    break
                except (httpx.ConnectError, httpx.RemoteProtocolError) as transport_error:
                    if attempt == 0 and _service_call_retry_safe(domain, service):
                        LOGGER.debug("HA 服务调用复用了已断开的连接，重试一次：%s.%s", domain, service)
                        continue
                    raise HAClientError(ha_errors.service_call_failed(transport_error)) from transport_error
        except httpx.HTTPStatusError as error:
            raise self._service_status_error(error, domain, service, entity_id) from error
        except TimeoutError as error:
            raise HAClientError(ha_errors.operation_timeout()) from error
        except (ControlCatalogChanged):
            raise
        except (httpx.HTTPError, ValueError) as error:
            raise HAClientError(ha_errors.service_call_failed(error)) from error
        # HA 对不可用实体同样返回 HTTP 200（只是把该实体跳过），仅看状态码会把「设备离线、指令根本没执行」误判为成功；这里按响应中的实体状态复核，命中 unavailable 直接判失败，交由上层重试/回滚/提示。
        if not assigned:
            raise HAClientError(ha_errors.service_call_not_answered(domain, service))
        if _response_reports_unavailable(result, entity_id):
            raise HAClientError(ha_errors.entity_unavailable(entity_id, domain, service))
        return result

    def _service_status_error(
        self,
        error: httpx.HTTPStatusError,
        domain: str,
        service: str,
        entity_id: str,
    ) -> Exception:
        """把「服务调用收到非 2xx」翻成 HomeOS 的异常，不在这里 raise。

        独立成方法是为了把两个分支从 ``call_service`` 里挪出来：那条链本身已经很长，
        再加判据会混进「服务调用」和「状态码翻译」两件事。

        401/403 归为 ``HAAuthError``（令牌问题）；其余一律 ``HAClientError``。上游 5xx
        基本等于「某个集成在服务处理里抛了未捕获异常」——小米 / 美的这类云端集成在设备
        超时后会 RuntimeError 一路冒到 aiohttp，HA 直接回 500，body 里没有可用信息。
        目标实体只在这里出现，缺了这行日志就只能看到前端那句「服务调用失败」。
        """
        status_code = error.response.status_code
        if status_code in {401, 403}:
            return HAAuthError(ha_errors.token_invalid())
        if status_code >= 500:
            LOGGER.warning(
                "HA 服务调用被上游拒绝：%s.%s → %s | HTTP %s",
                domain,
                service,
                entity_id,
                status_code,
            )
        return HAClientError(ha_errors.service_http_status(status_code))

    async def _call_websocket_operation(
        self,
        operation: str,
        domain: str,
        service: str,
        entity_id: str,
        data: dict[str, Any],
    ) -> Any:
        """执行一条 HA WebSocket 命令，并保留 REST 通道的错误语义。"""
        # ``calendar.update_event`` 的 ``start``/``end`` 在 WS 命令里叫``dtstart``/``dtend``；两者同时出现说明前端传了两套时间，直接拒。
        if (domain, service) == ("calendar", "update_event") and isinstance(data.get("event"), dict):
            event = data["event"]
            if "start" in event or "end" in event:
                if "dtstart" in event or "dtend" in event:
                    raise HAClientError("日程时间字段重复，请检查输入。")
                data = {
                    **data,
                    "event": {
                        {"start": "dtstart", "end": "dtend"}.get(key, key): value for key, value in event.items()
                    },
                }
        # ``stt`` / ``radio_frequency`` 的列表命令返回整张表，需要按实体筛出一行。
        scoped = domain not in {"stt", "radio_frequency"}
        catalog = self._control_pool.catalog if self._control_pool is not None else None
        websocket = await self.connect_websocket()
        try:
            if self.after_control_wait is not None:
                checked = self.after_control_wait()
                if inspect.isawaitable(checked):
                    await checked
            elif self._control_pool is not None and self._control_pool.catalog is not catalog:
                raise ControlCatalogChanged()
            if self._control_pool is not None and self._control_pool.closed:
                raise ControlCatalogChanged()
            if self.control_deadline is not None:
                self.control_deadline.begin_send()
            async with asyncio.timeout(self.timeout):
                result = await self.command(
                    websocket,
                    1,
                    operation,
                    **({"entity_id": entity_id} if scoped else {}),
                    **data,
                )
        except TimeoutError as error:
            raise HAClientError(ha_errors.operation_timeout()) from error
        finally:
            await websocket.close()
        if scoped:
            return result
        key = "providers" if domain == "stt" else "transmitters"
        rows = result.get(key, []) if isinstance(result, dict) else []
        return next(
            (
                row
                for row in rows
                if isinstance(row, dict)
                and (
                    row.get("engine_id") == entity_id.partition(".")[2]
                    if domain == "stt"
                    else row.get("entity_id") == entity_id
                )
            ),
            {},
        )

    async def _inline_generated_image(self, client: httpx.AsyncClient, result: Any) -> Any:
        """把 ``ai_task.generate_image`` 返回的相对 URL 取成 ``data:`` URL（实现见 ``client_control``）。"""
        return await inline_generated_image(self.base_url, client, result)

    async def browse_media(
        self,
        entity_id: str,
        media_content_id: str = "media-source://",
        media_content_type: str | None = None,
    ) -> Any:
        """浏览 Home Assistant 中某个媒体播放器实体的媒体源。"""
        payload = {"media_content_id": media_content_id}
        websocket = await self.connect_websocket()
        try:
            return await self.command(websocket, 1, "media_source/browse_media", **payload)
        finally:
            await websocket.close()

    async def browse_player_media(
        self,
        entity_id: str,
        media_content_id: str = "",
        media_content_type: str | None = None,
    ) -> Any:
        """使用集成自带的媒体库；content id 为空时请求其根目录。"""
        payload = {"entity_id": entity_id}
        if media_content_id:
            payload["media_content_id"] = media_content_id
        if media_content_type:
            payload["media_content_type"] = media_content_type
        websocket = await self.connect_websocket()
        try:
            return await self.command(websocket, 1, "media_player/browse_media", **payload)
        finally:
            await websocket.close()

    async def fetch_cover_journeys(self, entity_id: str, start: str) -> list[dict[str, Any]]:
        """Single-entity, attribute-preserving read. Never change chart semantics."""
        encoded_start = quote(start, safe="")
        params = {
            "filter_entity_id": entity_id,
            "significant_changes_only": "0",
            "skip_initial_state": "1",
        }
        try:
            async with httpx.AsyncClient(
                timeout=min(float(self.timeout), 30.0),
                verify=self.verify_tls,
                headers=self.headers,
                trust_env=not self._bypass_environment_proxy,
            ) as client, client.stream(
                "GET",
                f"{self.base_url}/api/history/period/{encoded_start}",
                params=params,
            ) as response:
                response.raise_for_status()
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=65536):
                    body.extend(chunk)
                    if len(body) > 4 * 1024 * 1024:
                        raise HAClientError("Home Assistant 历史数据超过大小上限。")
                payload = json.loads(body)
        except httpx.HTTPStatusError as error:
            raise HAClientError(f"Home Assistant 历史数据返回 HTTP {error.response.status_code}。") from error
        except (httpx.HTTPError, ValueError) as error:
            raise HAClientError(ha_errors.history_fetch_failed(error)) from error
        if not isinstance(payload, list):
            return []
        groups = [group for group in payload if isinstance(group, list)]
        rows: list[dict[str, Any]] = []
        for group in groups:
            for row in group:
                if isinstance(row, dict) and row.get("entity_id") == entity_id:
                    rows.append(row)
        return rows

    async def fetch_history(self, entity_id: str, start_time: str) -> list[dict[str, Any]]:
        encoded_start = quote(start_time, safe="")
        params = {
            "filter_entity_id": entity_id,
            "no_attributes": "1",
            "significant_changes_only": "1",
        }
        try:
            async with self._http_client() as client:
                response = await client.get(
                    f"{self.base_url}/api/history/period/{encoded_start}",
                    params=params,
                    headers=self.headers,
                    timeout=self.timeout,
                )
                response.raise_for_status()
                payload = response.json()
        except httpx.HTTPStatusError as error:
            raise HAClientError(f"Home Assistant 历史数据返回 HTTP {error.response.status_code}。") from error
        except (httpx.HTTPError, ValueError) as error:
            raise HAClientError(ha_errors.history_fetch_failed(error)) from error
        if not isinstance(payload, list) or not payload or not isinstance(payload[0], list):
            return []
        return [item for item in payload[0] if isinstance(item, dict)]
