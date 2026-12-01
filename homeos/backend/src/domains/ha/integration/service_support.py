"""``HAConnectorService`` 的模块常量与纯函数（各族 mixin 共用）。"""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Callable
from typing import Any

import httpx

# ===== service_idempotency.py =====
#: 动作型服务：每次执行都会改变状态，传输层失败后重放可能把用户意图反转。
_NON_IDEMPOTENT_SERVICES = frozenset(
    {
        "play_pause",
        "media_play_pause",
        "next",
        "previous",
        "next_track",
        "previous_track",
        "cycle",
        "increase_speed",
        "decrease_speed",
        "play_media",
        "send_command",
        "speak",
        "say",
        "process",
        "trigger",
        "run",
        "call_service",
        "reload",
        "restart",
    }
)

#: 整域一律不重试：这些域里的服务**绝大多数**是「做一件事」而不是「把某个状态设成 X」，
#: 重复执行 = 重复副作用（重复开锁 / 重复布防 / 重复推送通知）。
#:
#: 按服务名列举救不了这条：``script.turn_on``、``automation.trigger``、``notify.*``、
#: ``tts.speak`` 的名字里都没有 ``toggle``/``play_pause``，旧实现因此把它们全判成可安全
#: 重放，而重试场景恰恰是「请求可能已经写出去了」（keep-alive 复用连接上的
#: ``RemoteProtocolError``）。宁可失败一次让上层如实报错，也不能让「离家场景」把门锁开两遍。
#:
#: ``media_player`` 虽然也有 ``volume_set`` 这类幂等服务，但同一域里 ``play_media`` /
#: ``media_next`` 会在被重放时跳过一首歌 —— 一域之内两种语义并存时，按域保守处理。
_NON_IDEMPOTENT_DOMAINS = frozenset(
    {
        "script",
        "automation",
        "notify",
        "remote",
        "tts",
        "media_player",
        "number",
        "alarm_control_panel",
        "camera",
        "siren",
        "button",
        "shell_command",
        "conversation",
        "assist_satellite",
        "ai_task",
        "update",
        "persistent_notification",
        "todo",
        "calendar",
        "valve",
    }
)

#: 显式幂等的服务名：写的是「设成某个值」而不是「做一件事」，重复下发结果相同。
#: 这一层比域更细，且排在域判断**之后** —— ``script.turn_on`` 不会被这里救回来。
_IDEMPOTENT_SERVICES = frozenset(
    {
        "turn_on",
        "turn_off",
        "set_cover_position",
        "set_cover_tilt_position",
        "set_temperature",
        "set_hvac_mode",
        "set_fan_mode",
        "set_humidity",
        "set_preset_mode",
        "set_swing_mode",
        "select_option",
        "select_source",
        "volume_set",
        "volume_mute",
        "repeat_set",
        "set_value",
    }
)


def _service_call_retry_safe(domain: str, service: str) -> bool:
    if domain in _NON_IDEMPOTENT_DOMAINS:
        return False
    if service.startswith("toggle") or service.endswith("_toggle"):
        # ``toggle`` 语义本身就是「读当前态再取反」，第二次执行等于撤销第一次。
        return False
    if service in _IDEMPOTENT_SERVICES:
        return True
    return service not in _NON_IDEMPOTENT_SERVICES


# ===== service_timeouts.py =====
#: 慢服务统一超时（秒）：AI 生成、语音提问、固件安装都可能跑几十秒。
SLOW_SERVICE_TIMEOUT = 115

#: 单次控制请求的超时上限（秒）。远程学习按条数放大后理论上可达数小时，
#: 而控制连接池只有 16 条 —— 几个「学习一整套遥控器」的请求就能把全屋控制饿死。
#: 前端同一算法的转圈预算也远小于这个值，超出后前端早已放弃等待。
REMOTE_LEARNING_MAX_TIMEOUT = 180


def slow_service_timeout(domain: str, service: str, default: float) -> float:
    """慢服务超时；非慢服务返回调用方默认值。"""
    if is_slow_service(domain, service):
        return max(default, SLOW_SERVICE_TIMEOUT)
    return default


def is_slow_service(domain: str, service: str) -> bool:
    """该服务是否属于「慢服务」（AI 生成 / 语音提问 / 固件安装 / 远程学习）。

    慢服务占用连接的时间是秒到分钟级，必须与控制类请求分开配额，否则几次学习就能
    把 16 槽的控制池排满。
    """
    if domain == "ai_task" or (domain == "update" and service == "install"):
        return True
    if domain == "assist_satellite" and service == "ask_question":
        return True
    return (domain, service) == ("remote", "learn_command")


def remote_learning_timeout(data: dict[str, Any]) -> float:
    """学习红外/射频指令的超时：一条指令码通常要按下再等待，按条数放大。

    与前端 ``control-timeout.ts`` 同一套算法（前端用来决定"按钮转圈多久"，
    后端用来决定"HTTP 请求等多久"），差一个常数就出现"前端已超时、后端还在等"。

    末尾按 :data:`REMOTE_LEARNING_MAX_TIMEOUT` 封顶：不封顶时 64 条 × 2 相 × 60s
    可达 7695s（约 2 小时），期间每条都占着一个控制连接池槽位。
    """
    wait = data.get("timeout")
    if not isinstance(wait, (int, float)) or isinstance(wait, bool) or not math.isfinite(wait) or wait <= 0:
        wait = 60
    commands = data.get("command")
    count = max(1, min(64, len(commands))) if isinstance(commands, list) else 1
    phases = 2 if data.get("command_type") == "rf" else 1
    return float(min(REMOTE_LEARNING_MAX_TIMEOUT, min(60, wait) * count * phases + 15))


# ===== states_snapshot.py =====
#: 在途任务挂在 client 上（缺省）或调用方提供的共享登记表里的键名。
_INFLIGHT_ATTR = "_states_snapshot_task"


async def fetch_all_states_single_flight(
    client: Any,
    auth_error: Callable[[], Exception],
    registry: dict[str, Any] | None = None,
) -> Any:
    """拉全量 ``/api/states``；同一 ``registry`` 上的并发调用共享同一个在途请求。

    ``registry`` 必须由调用方提供**跨实例共享**的字典（连接器级别）：``client_for``
    每次都会新建 ``HAClient``，在途任务挂在实例上就等于没有合并 —— 多块屏同时上线
    仍会各拉一份全量（实测 1455 个实体）。缺省时退回实例属性，保持单测与一次性脚本
    的既有语义。
    """
    owner = registry if registry is not None else client.__dict__
    # 按基地址分桶：同一份登记表被多条 HA 连接记录共用时（换地址 / 主备端点切换），
    # 不同实例的在途请求绝不能合并 —— 否则会把 A 的全量状态喂给 B。
    key = f"{_INFLIGHT_ATTR}:{getattr(client, 'base_url', '') or ''}"
    task = owner.get(key)
    if task is None or task.done():

        async def load() -> Any:
            async with client._http_client() as http:
                response = await http.get(
                    f"{client.base_url}/api/states",
                    headers=client.headers,
                    timeout=client.timeout,
                )
                if response.status_code in {401, 403}:
                    raise auth_error()
                response.raise_for_status()
                return response.json()

        task = asyncio.ensure_future(load())
        owner[key] = task
        # 所有等待者都被取消时任务仍会完成；兜底取一次异常，避免
        # "Task exception was never retrieved" 的日志噪音。
        task.add_done_callback(lambda finished: finished.exception() if not finished.cancelled() else None)
    return await asyncio.shield(task)


#: 各族写同一路日志。名字必须落在 ``homeos`` 树里：主应用只给 ``homeos.*`` 与 uvicorn
#: 挂 handler（见 ``platform/core/log.py:configure_app_logging``），root 上没有 handler，
#: 树外日志会落到 ``logging.lastResort`` —— 无时间戳 / 无 pid 的裸消息写 stderr，且只放行
#: WARNING 以上。``homeos.ha_connector`` 在 ``log.py`` 的中文映射表里显示为「HA连接器」。
LOGGER = logging.getLogger("homeos.ha_connector")
HA_ENDPOINT_RECHECK_SECONDS = 60
LIVE_EVENT_TYPES = ("state_changed", "entity_registry_updated", "device_registry_updated", "area_registry_updated")
INCREMENTAL_FLUSH_SECONDS = 10
REGISTRY_REFRESH_DEBOUNCE_SECONDS = 1.5
STATE_FETCH_RETRY_DELAYS = (0.2, 0.6)
HISTORY_FETCH_CONCURRENCY = 2
HISTORY_CACHE_SECONDS = 30
#: haConnector / other 高级参数（重连退避、心跳、历史缓存上限）的读取缓存窗口（秒）。
_HA_TUNING_TTL_SECONDS = 5.0
#: 实时连接 pong 等待总窗口的下限（秒）。
#:
#: ``wsPongTimeoutMs × wsHeartbeatMaxMisses`` 是用户可以调小的配置，但直接拿它当总窗口
#: 会让「一次 pong 丢失」拆掉一条仍然健康的连接：HA 侧只是瞬时卡了一下，客户端却要
#: 断开并重做一次全量同步（实测 1455 个实体、中位 ~9 秒）。给总窗口一个下限，把一次
#: 瞬时卡顿的代价从「掉线重同步」降为「最多晚 1 分钟发现」。
WS_PONG_TIMEOUT_FLOOR_SECONDS = 60.0

#: 注册表事件（entity / device / area）在收包循环里的排队上限与单批上限。
#:
#: 这三类事件过去是在 ``recv`` 循环里**同步落库**（每条一次事务 + 三次 COUNT + 一次
#: 目录广播）。HA 重启 / 集成重载时它们成串到达，收包循环被数据库阻塞，而实时连接的
#: ``max_queue`` 只有 4，反压很快会传导回 HA 侧。改成「进队列 + 独立 worker 成批落库」：
#: 收包循环只做一次 ``put_nowait``，积压时丢最旧（下一轮周期对账会补齐目录）。
REGISTRY_EVENT_QUEUE_MAX = 512
REGISTRY_EVENT_BATCH_MAX = 64
# 实体翻译表只随 HA 版本变化，编辑器/墙屏每次加载都重拉一遍纯属浪费（实测 12 个集成 ~3s）。
TRANSLATION_CACHE_SECONDS = 600
# 并发探测端点时，先用一个的成功结果之后，再给更高优先级端点留的追赶窗口。
ENDPOINT_PRIORITY_GRACE_SECONDS = 0.25
STATE_FETCH_REQUIRED_ATTRIBUTES = {
    "climate": {
        "fan_modes",
        "hvac_modes",
        "swing_modes",
        "temperature",
        "preset_modes",
        "supported_features",
        "current_temperature",
    }
}

#: 一轮失败的归类：决定控制台用哪一档日志、要不要打堆栈（见 :func:`classify_connector_failure`）。
FAILURE_DISCONNECTED = "disconnected"
FAILURE_OFFLINE = "offline"
FAILURE_UNEXPECTED = "unexpected"

#: 同类故障在控制台的重复提示间隔（秒）。
#:
#: HA 停机时重连退避封顶 10s ≈ 每分钟 6 轮，逐轮打一行会把控制台变成心跳；而原因没变时
#: 第 6 行不比第 1 行多任何信息。这里压到一分钟一行，其余降到 DEBUG（默认 info 级别看不到）。
OFFLINE_LOG_INTERVAL_SECONDS = 60.0


def classify_connector_failure(error: BaseException) -> str:
    """把一轮连接失败归成三类，决定日志应当多详细。

    HA 停机、Wi-Fi 切换、反向代理重启之后连接器会持续重试，这些失败对用户只有一句话的
    价值，堆栈也没有新增信息（每一轮的调用点是同一个），却会把控制台刷满：

    - ``FAILURE_DISCONNECTED``：实时连接被对端正常关闭（1000 / 1001），不是故障；
    - ``FAILURE_OFFLINE``：地址连不上、令牌失效、证书不受信任等**已知原因**的不可用
      （``HAClientError`` 已经把原因翻成了中文短句），只需要一行摘要；
    - ``FAILURE_UNEXPECTED``：其他异常，才值得保留完整堆栈。
    """
    # 失败分类只在 HA 连接出问题时才跑；websockets 的导入链（约 20 ms）不应算进冷启动。
    import websockets.exceptions

    from .client import HAClientError

    if isinstance(error, websockets.exceptions.ConnectionClosedOK):
        return FAILURE_DISCONNECTED
    if isinstance(
        error,
        (
            websockets.exceptions.ConnectionClosed,
            HAClientError,
            httpx.HTTPError,
            OSError,
            TimeoutError,
        ),
    ):
        return FAILURE_OFFLINE
    return FAILURE_UNEXPECTED


#: 断开**原因**分类：决定重连提示里给用户什么建议（与上面「日志档位」正交）。
#:
#: 同为 ``FAILURE_OFFLINE``（一行摘要就够），令牌失效和网线掉了对用户的意义完全不同：
#: 前者重试一万次也不会成功、必须让用户换令牌，后者等 HA 起来即可。所以再分一层，
#: 只用来选提示语（见 :data:`DISCONNECT_REASON_HINTS`），不改日志档位。
FAILURE_AUTH = "auth"
FAILURE_NETWORK = "network"
FAILURE_PROTOCOL = "protocol"
FAILURE_UNKNOWN = "unknown"

#: 各原因的「下一步怎么办」简短提示；没有可操作项的原因（正常断开）不在此表。
DISCONNECT_REASON_HINTS = {
    FAILURE_AUTH: "Home Assistant 令牌可能已失效或被停用，请到 HA「安全 → 长期访问令牌」重新生成并更新连接",
    FAILURE_NETWORK: "请确认 Home Assistant 正在运行，地址与端口可达（内网优先）",
    FAILURE_PROTOCOL: "对端返回的内容不像 Home Assistant，请确认地址指向 HA 本体而非反向代理登录页",
}


def classify_disconnect_reason(error: BaseException) -> str:
    """把一次断开按「用户能不能自己修」重新分类，用于重连提示语。

    与 :func:`classify_connector_failure` 正交：那边决定打哪一档日志（要不要堆栈），
    这边决定是否值得提示用户动手。判断顺序按「越能归因越先判」：
    鉴权类异常在 ``HAClient`` 里已经翻译成中文短句，这里只认类型。
    """
    from .client import HAAuthError, HAClientError, HAProtocolError

    if isinstance(error, HAAuthError):
        return FAILURE_AUTH
    if isinstance(error, HAProtocolError):
        return FAILURE_PROTOCOL
    # 失败分类只在 HA 连接出问题时才跑；websockets 的导入链（约 20 ms）不应算进冷启动。
    import websockets.exceptions

    if isinstance(error, websockets.exceptions.ConnectionClosedOK):
        # 对端正常关连接（HA 重启 / 反代换后端）：不是故障，也没有可操作项。
        return FAILURE_DISCONNECTED
    if isinstance(
        error,
        (
            websockets.exceptions.ConnectionClosed,
            HAClientError,
            httpx.HTTPError,
            OSError,
            TimeoutError,
        ),
    ):
        return FAILURE_NETWORK
    return FAILURE_UNKNOWN


def state_requires_fetch_retry(entity_id: str, state: dict | None) -> bool:
    """判断某个实体的状态是否缺失或残缺、需要重新拉取。

    不在 ``STATE_FETCH_REQUIRED_ATTRIBUTES`` 白名单里的域只要有状态就算完整；sensor 例外：
    unknown / unavailable 是「还没读到值」的占位状态，必须重拉，否则图表永远停在未知。
    """
    domain = entity_id.partition(".")[0]
    required_attributes = STATE_FETCH_REQUIRED_ATTRIBUTES.get(domain)
    if required_attributes is None:
        if state is None:
            return True
        return domain == "sensor" and str(state.get("state") or "").strip().casefold() in {"unknown", "unavailable"}
    attributes = state.get("attributes") if isinstance(state, dict) else None
    return not isinstance(attributes, dict) or not required_attributes.intersection(attributes)
