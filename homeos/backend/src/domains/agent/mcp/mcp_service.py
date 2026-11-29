"""MCP 网关服务（对齐 Nest ``mcp.service.ts``）。"""

from __future__ import annotations

import hmac
import json
import logging
import os
from collections.abc import Mapping
from typing import Any

from starlette.exceptions import HTTPException as StarletteHTTPException

from .mcp_protocol import DEFAULT_SERVER_VERSION, McpHandlerDeps, handle_mcp_json_rpc
from ..runtime.agent_actor import AGENT_CONTROL_TOOLS, AgentActor
from ..runtime.service_support import apply_device_allowlist
from ..runtime.tool_i18n import localize_tool_schemas
from ..state.store import MemoryStateStore, SharedStateStore
from ....config import environment_is_production_from
from ....platform.core.db.db_exec import run_db
from ....platform.core.db.json_field import read_json_object
from ....platform.core.db.models import User
from ....platform.security.auth_context import resolve_restrictions

#: 审计结论 → (日志级别, 中文状态)。与 ``AgentService`` 的映射同口径，
#: 但放在本模块避免为一个字典把 runtime.service 整条依赖链拉进来。
_MCP_AUDIT_STATUS: dict[str, tuple[str, str]] = {
    "success": ("success", "成功"),
    "unverified": ("warning", "已下发未确认"),
    "failed": ("error", "失败"),
    "blocked": ("warning", "已拦截"),
}

logger = logging.getLogger("homeos.agent.mcp")


def _js_stringify(value: Any) -> str:
    """对齐 JS ``JSON.stringify``（紧凑分隔符、不转义中文）。"""
    try:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    except (TypeError, ValueError):  # fmt: skip
        return ""


def _safe_equal_string(left: str, right: str) -> bool:
    """恒定时间字符串比较（MCP Key / 同类密钥）；长度不等直接拒绝。"""
    try:
        buf_a = left.encode()
        buf_b = right.encode()
    except (UnicodeEncodeError, AttributeError):  # fmt: skip
        return False
    if len(buf_a) != len(buf_b):
        return False
    return hmac.compare_digest(buf_a, buf_b)


def _forbidden(message: str) -> StarletteHTTPException:
    """构造 Nest ``ForbiddenException`` 等价的 403（error='Forbidden'、errorCode=UNKNOWN）。"""
    return StarletteHTTPException(status_code=403, detail=message)


def _unauthorized(message: str) -> StarletteHTTPException:
    """构造 Nest ``UnauthorizedException`` 等价的 401（error='Unauthorized'、errorCode=UNKNOWN）。"""
    return StarletteHTTPException(status_code=401, detail=message)


def _too_many_requests(message: str) -> StarletteHTTPException:
    """MCP 客户端级限流：429（与路由级限流同语义）。"""
    return StarletteHTTPException(status_code=429, detail=message)


#: MCP 客户端标识最大长度
MAX_CLIENT_ID_LENGTH = 64
#: 客户端限流记录的客户端数上限：clientId 来自请求头，必须防止无界内存增长
MAX_TRACKED_CLIENTS = 4096
#: 共享状态命名空间（MCP 客户端限流）
CLIENT_RATE_NAMESPACE = "agent.mcp.rate"
#: 每多少次限流检查做一次容量剪枝。
#: 每请求都数一遍 4096 行不划算（要反序列化全部记录），所以按固定间隔剪；
#: 代价是峰值会短暂超出上限 RATE_PRUNE_INTERVAL 条，量级仍是有界的。
RATE_PRUNE_INTERVAL = 64


def normalize_client_id(raw: Any) -> str:
    """收敛 MCP 客户端标识：只保留安全字符并截断。

    客户端标识会进入会话 key 与日志，不能允许换行 / 分隔符注入；空值返回空串，
    由调用方回退到 IP 或 ``anon``。
    """
    text = str(raw or "").strip()
    if not text:
        return ""
    safe = "".join(ch for ch in text if ch.isalnum() or ch in "._:-")
    return safe[:MAX_CLIENT_ID_LENGTH]


class McpGatewayService:
    """MCP 网关服务：JSON-RPC 协议路由 + 鉴权 + 执行身份解析。"""

    def __init__(
        self,
        agent_service: Any,
        tools: Any,
        agent_config: Any,
        session_factory: Any,
        env: Mapping[str, str] | None = None,
        server_version: str = "",
        is_production: bool | None = None,
        lang_templates: Any = None,
        store: SharedStateStore | None = None,
        audit_log: Any = None,
    ) -> None:
        self._agent_service = agent_service
        self._tools = tools
        self._agent_config = agent_config
        self._lang_templates = lang_templates
        self._session_factory = session_factory
        self._env = env
        #: 全局操作日志：细粒度控制工具经 MCP 直调时也必须留痕（与 AgentService 同口径）。
        self._audit_log = audit_log
        #: 生产标记：优先用应用装配注入的 ``settings.is_production``（唯一真源）；
        #: 未注入时按同一口径从 env 映射推导，避免这里再写一份「NODE_ENV == production」。
        self._is_production = (
            is_production
            if is_production is not None
            else environment_is_production_from(env if env is not None else os.environ)
        )
        #: serverInfo.version（缺省 0.0.0，由 app 装配时注入应用版本）
        self._server_version = server_version
        #: 密钥轮换提醒只输出一次，避免每个请求刷告警
        self._key_reminder_logged = False
        #: 「白名单未配置」告警同样只输出一次（非生产放行分支）。
        self._allowlist_warning_logged = False
        #: 「白名单已配置但取不到客户端 IP」告警只输出一次（非生产放行分支）。
        self._unknown_ip_warning_logged = False
        #: 客户端维度限流窗口（走共享状态：多 worker 部署时阈值不被放大）
        self._store = store or MemoryStateStore()
        #: 限流记录容量剪枝计数（每 RATE_PRUNE_INTERVAL 次检查剪一次）
        self._rate_prune_tick = 0

    @property
    def _env_map(self) -> Mapping[str, str]:
        return self._env if self._env is not None else os.environ

    def _env_get(self, name: str) -> str:
        return str(self._env_map.get(name) or "")

    # IP 白名单
    def _resolve_ip_allowlist(self) -> list[str]:
        """MCP_GATEWAY_ALLOW_IPS 白名单（逗号分隔，支持精确 IP 与网段前缀，如 192.168.1.）。"""
        raw = self._env_get("MCP_GATEWAY_ALLOW_IPS")
        return [entry.strip() for entry in raw.split(",") if entry.strip()]

    def assert_ip_allowed(self, ip: str | None) -> None:
        """IP 白名单校验（**fail-closed**）。

        生产环境必须配置 ``MCP_GATEWAY_ALLOW_IPS``，否则拒绝全部 MCP 请求 ——
        留空即「谁都能访问 MCP 网关」，那不是宽容而是把网关变成未鉴权入口。

        非生产环境未配置白名单时放行（本地开发便利），但仍打一条告警：容器里
        ``NODE_ENV`` 常常没设置，这个分支很容易**在生产里也生效**而静默敞开网关。
        告警让「以为配了、其实没配」在日志里可见。

        取不到客户端 IP（代理没透传）时按同一口径处理：生产 fail-closed，非生产放行并告警。
        """
        allow = self._resolve_ip_allowlist()
        # 只有显式 development/dev/test/local 才允许空白名单 fail-open。
        # APP_ENVIRONMENT 空或未知时按生产 fail-closed，堵住「类生产未设 env」的历史脚枪。
        explicit_env = self._env_get("APP_ENVIRONMENT").strip().lower()
        known_non_prod = explicit_env in {"development", "dev", "test", "local"}
        fail_closed = self._is_production or not known_non_prod
        if not allow:
            if fail_closed:
                raise _forbidden("生产环境必须配置 MCP_GATEWAY_ALLOW_IPS（逗号分隔的 IP 或网段前缀）")
            if not self._allowlist_warning_logged:
                self._allowlist_warning_logged = True
                logger.warning(
                    "MCP 网关未配置 MCP_GATEWAY_ALLOW_IPS：非生产环境放行全部来源。"
                    "生产环境（APP_ENVIRONMENT=production）或未设置环境下这一项未配置会直接拒绝全部请求。"
                )
            return
        normalized = (ip or "").strip()
        normalized = normalized.removeprefix("::ffff:")
        if not normalized:
            # 白名单已配置但取不到客户端 IP：判据不明。
            # 生产 / 未识别环境 fail-closed；仅已知非生产与「白名单为空」分支同口径。
            if fail_closed:
                raise _forbidden("无法解析 MCP 网关客户端 IP，拒绝访问")
            if not self._unknown_ip_warning_logged:
                self._unknown_ip_warning_logged = True
                logger.warning(
                    "MCP 网关无法解析客户端 IP（代理未透传 X-Forwarded-For？）："
                    "非生产环境跳过 IP 白名单校验。生产环境会直接拒绝。"
                )
            return
        matched = False
        for entry in allow:
            candidate = entry.strip()
            candidate = candidate.removeprefix("::ffff:")
            if candidate == normalized or (candidate.endswith(".") and normalized.startswith(candidate)):
                matched = True
                break
        if not matched:
            raise _forbidden("MCP 网关 IP 不在白名单")

    # 网关密钥
    async def assert_gateway_key(self, api_key: str | None) -> None:
        """校验 MCP 网关密钥。

        优先 env MCP_GATEWAY_SECRET，其次 layout.agentConfig.mcpGatewaySecret。
        仅首次调用时输出密钥轮换提醒（弱密钥 / 未走环境变量）。
        """
        env_key = self._env_get("MCP_GATEWAY_SECRET").strip()
        layout_key = await self._agent_config.get_mcp_gateway_secret()
        expected = env_key or layout_key
        if not expected:
            raise _unauthorized("MCP 网关未配置密钥：请设置环境变量 MCP_GATEWAY_SECRET 或 agentConfig.mcpGatewaySecret")
        if not api_key or not _safe_equal_string(api_key, expected):
            raise _unauthorized("MCP 网关密钥无效")
        if len(expected) < 16:
            raise _unauthorized("MCP 网关密钥过短：请使用 ≥16 位随机字符串并定期轮换")
        if not self._key_reminder_logged:
            self._key_reminder_logged = True
            if not env_key:
                logger.warning(
                    "MCP 网关使用 agentConfig.mcpGatewaySecret 而非环境变量 MCP_GATEWAY_SECRET;"
                    "建议优先使用环境变量并定期轮换密钥"
                )

    def _audit_mcp_control(
        self,
        client: str,
        ip: str | None,
        name: str,
        args: dict[str, Any],
        result: Any,
        actor: AgentActor | None,
    ) -> None:
        """控制类工具经 MCP 直调时写一条全局操作日志（best-effort）。

        ``AgentService._call_tool`` 的审计只覆盖聊天链路；MCP 客户端走
        ``tools.execute`` 时若不留痕，「谁在什么时候把哪台设备关了」完全查不到。
        """
        if self._audit_log is None or name not in AGENT_CONTROL_TOOLS:
            return
        try:
            from ..runtime.audit import audit_target, control_outcome

            outcome = control_outcome(name, result)
            level, status = _MCP_AUDIT_STATUS.get(outcome, ("info", "已完成"))
            who = str(actor.username or actor.user_id) if actor is not None else "未绑定身份"
            self._audit_log.append(
                level,
                "智能管家",
                "设备操作",
                f"MCP · {audit_target(name, args) or name} · {status}（客户端 {client}）",
                context={
                    "entry": "mcp",
                    "tool": name,
                    "target": audit_target(name, args),
                    "user": who,
                    "client": client,
                    "ip": ip or "",
                    "outcome": outcome,
                },
            )
        except Exception:
            logger.warning("MCP 控制审计写入失败", exc_info=True)

    async def resolve_mcp_actor(self) -> AgentActor | None:
        """绑定 agentConfig.mcpActorUserId 对应的真实用户；未绑定则返回 ``None``。

        返回 ``None`` 表示「无执行身份」，控制类工具据此拒绝（「未绑定执行身份」）。
        """
        user_id = await self._agent_config.get_mcp_actor_user_id()
        if not user_id:
            return None
        try:
            actor = await run_db(self._load_mcp_actor, user_id)
            if actor is None:
                logger.warning("MCP 绑定用户不存在: %s", user_id)
            return actor
        except Exception as exc:
            logger.warning("解析 MCP 执行身份失败: %s", exc)
            return None

    def _load_mcp_actor(self, user_id: Any) -> AgentActor | None:
        with self._session_factory() as session:
            user = session.get(User, user_id)
            if user is None:
                return None
            prefs = read_json_object(user.preferences)
            return AgentActor(
                user_id=user.id,
                username=user.username,
                restrictions=resolve_restrictions(prefs),
            )

    # JSON-RPC 入口
    def _resolve_client_id(self, body: dict[str, Any], ip_address: str | None, header_client_id: str | None) -> str:
        """确定 MCP 客户端标识：请求头 → initialize.clientInfo.name → IP。

        同一 NAT 后面的多个 Agent 过去都落在 ``mcp:<ip>``，会共享会话上下文；
        加上客户端标识后按客户端隔离，取不到时保持原有 IP 语义。

        **未配置 ``MCP_CLIENT_KEYS`` 时不采信客户端自报的名字**：这个值同时用于
        配额、作用域与会话桶，而请求头 / ``clientInfo.name`` 完全由调用方自选 ——
        逐请求换一个名字就能绕过每客户端限流并拿到全新会话。没有密钥可绑定时
        只有 IP 是可信的。
        """
        has_client_keys = bool(self._read_env_map("MCP_CLIENT_KEYS"))
        if has_client_keys:
            client = normalize_client_id(header_client_id)
            if client:
                return client
            params = body.get("params") if isinstance(body, dict) else None
            if isinstance(params, dict):
                client_info = params.get("clientInfo")
                if isinstance(client_info, dict):
                    client = normalize_client_id(client_info.get("name"))
            if client:
                return client
        return normalize_client_id(ip_address) or "anon"

    def _check_client_rate(self, client_id: str) -> None:
        """客户端级限流（默认 60 次 / 60 秒，MCP_CLIENT_RATE_LIMIT 可调；0 关闭）。

        计数放在共享状态里：多 worker 时若各记一份，实际放行量是配置值 × worker 数，
        限流形同虚设。窗口用 ``time.time()`` 而非 ``monotonic()`` —— 后者跨进程不可比。
        """
        raw_limit = self._env_get("MCP_CLIENT_RATE_LIMIT").strip()
        try:
            limit = int(float(raw_limit)) if raw_limit else 60
        except ValueError:
            limit = 60
        if limit <= 0:
            return
        try:
            window = float(self._env_get("MCP_CLIENT_RATE_WINDOW_SECONDS") or 60.0)
        except ValueError:
            window = 60.0
        if not self._store.hit(CLIENT_RATE_NAMESPACE, client_id, limit=limit, window_seconds=window):
            raise _too_many_requests(f"MCP 客户端 {client_id} 请求过于频繁，请稍后再试")
        self._rate_prune_tick += 1
        if self._rate_prune_tick % RATE_PRUNE_INTERVAL == 0:
            self._store.prune(CLIENT_RATE_NAMESPACE, MAX_TRACKED_CLIENTS)

    def _read_env_map(self, name: str) -> dict[str, Any]:
        """读取 JSON 对象型环境变量；格式非法时按未配置处理（不让坏配置锁死网关）。"""
        raw = self._env_get(name).strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):  # fmt: skip
            logger.warning("%s 不是合法 JSON，已忽略", name)
            return {}
        return parsed if isinstance(parsed, dict) else {}

    def _authorize_client(self, client_id: str, client_key: str | None) -> None:
        """可选的按客户端密钥校验（``MCP_CLIENT_KEYS``）。

        未配置该变量时保持原有「网关密钥即可」的行为；一旦配置则**只放行**清单内
        且密钥匹配的客户端，避免一把网关密钥被所有第三方 Agent 共享。
        """
        keys = self._read_env_map("MCP_CLIENT_KEYS")
        if not keys:
            return
        expected = keys.get(client_id)
        if not isinstance(expected, str) or not expected:
            raise _unauthorized(f"MCP 客户端 {client_id} 未授权：请配置 MCP_CLIENT_KEYS")
        provided = str(client_key or "")
        if not provided or not _safe_equal_string(provided, expected):
            raise _unauthorized(f"MCP 客户端 {client_id} 密钥无效")

    def _client_scopes(self, client_id: str) -> set[str] | None:
        """可选的按客户端作用域（``MCP_CLIENT_SCOPES``）。

        ``None`` = 未配置，不限制；配置后未列出的客户端默认只有 ``read``，
        需要控制设备必须显式授予 ``control``。
        """
        raw = self._read_env_map("MCP_CLIENT_SCOPES")
        if not raw:
            return None
        scopes = raw.get(client_id)
        if not isinstance(scopes, list):
            return {"read"}
        return {str(item) for item in scopes if str(item) in ("read", "control")}

    async def handle(
        self,
        body: dict[str, Any],
        ip: str | None = None,
        client_id: str | None = None,
        client_key: str | None = None,
    ) -> dict[str, Any]:
        """处理一次 MCP JSON-RPC 请求。

        - 记录客户端标识 / 来源 IP / 方法 / 工具名到日志，便于第三方 Agent 异常排查
        - 客户端级限流与会话隔离（``mcp:<clientId>``）
        - 把 HomeToolsService / AgentService 注入为 handle_mcp_json_rpc 的依赖回调
        """
        from ...channels.reply import format_channel_reply

        payload = body if isinstance(body, dict) else {}
        resolved_client = self._resolve_client_id(payload, ip, client_id)
        self._authorize_client(resolved_client, client_key)
        self._check_client_rate(resolved_client)
        scopes = self._client_scopes(resolved_client)
        method = str(payload.get("method") or "")
        params = payload.get("params")
        tool_name = ""
        if isinstance(params, dict) and "name" in params:
            tool_name = str(params.get("name") or "")
        # 操作审计：记录客户端标识 / IP / 方法与被调用的工具，便于排查第三方 Agent 异常调用
        logger.info(
            "[MCP] 客户端=%s 方法=%s%s IP=%s 作用域=%s",
            resolved_client,
            method,
            f" 工具={tool_name}" if tool_name else "",
            ip or "-",
            ",".join(sorted(scopes)) if scopes is not None else "all",
        )

        def list_fine_tools() -> list[Any]:
            lang = getattr(getattr(self._lang_templates, "current", None), "lang", "zh")
            return localize_tool_schemas(self._tools.get_tool_schemas(), lang)

        async def call_smart_home(message: str) -> dict[str, Any]:
            from ..runtime.service import AgentChatOptions

            if scopes is not None and "control" not in scopes:
                raise _forbidden(f"MCP 客户端 {resolved_client} 只有只读作用域，禁止执行自然语言控制")
            actor = await self.resolve_mcp_actor()
            result = await self._agent_service.chat(
                message,
                [],
                AgentChatOptions(
                    actor=actor,
                    session_id=f"mcp:{resolved_client}",
                    entry="mcp",
                ),
            )
            text_reply = format_channel_reply(result.to_dict() if hasattr(result, "to_dict") else result)
            if result.outcome == "success" and not text_reply:
                text_reply = f"已成功执行「{message}」"
            return {
                "text": text_reply or "已处理",
                "isError": result.outcome in ("failed", "blocked"),
            }

        async def call_fine_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
            if scopes is not None and "control" not in scopes and name in AGENT_CONTROL_TOOLS:
                raise _forbidden(f"MCP 客户端 {resolved_client} 只有只读作用域，禁止调用控制工具 {name}")
            # 与 ``AgentService.chat`` 同口径：叠加「设置 → 设备范围」白名单。
            # 少了这一步，MCP 客户端能直接控制白名单之外的设备，而该开关在界面上
            # 声称覆盖「所有下发工具的入口」。
            actor = await apply_device_allowlist(self._agent_config, await self.resolve_mcp_actor())
            tool_result = await self._tools.execute(name, args, actor)
            self._audit_mcp_control(resolved_client, ip, name, args, tool_result, actor)
            is_error = bool(isinstance(tool_result, dict) and "error" in tool_result and tool_result.get("error"))
            return {"text": _js_stringify(tool_result), "isError": is_error}

        async def read_resource(uri: str) -> dict[str, Any]:
            actor = await self.resolve_mcp_actor()
            tool = (
                "get_home_status"
                if uri == "homeos://status"
                else "list_areas"
                if uri == "homeos://areas"
                else "list_scenes"
                if uri == "homeos://scenes"
                else ""
            )
            if not tool:
                return {"text": "{}", "mimeType": "application/json", "isError": True}
            tool_result = await self._tools.execute(tool, {}, actor)
            return {"text": _js_stringify(tool_result), "mimeType": "application/json"}

        deps = McpHandlerDeps(
            list_fine_tools=list_fine_tools,
            call_smart_home=call_smart_home,
            call_fine_tool=call_fine_tool,
            read_resource=read_resource,
            server_version=self._server_version or DEFAULT_SERVER_VERSION,
        )
        return await handle_mcp_json_rpc(payload or {"method": ""}, deps)


__all__ = [
    "CLIENT_RATE_NAMESPACE",
    "MAX_CLIENT_ID_LENGTH",
    "McpGatewayService",
    "normalize_client_id",
]
