"""原始 WebSocket 升级反代路由（``/api/v1/ha/webrtc-ws`` + ``/api/v1/embed-proxy/*``）。

对齐 Nest ``main.ts`` 挂载的两条 raw ``upgrade`` 处理器；二者不是控制器路由，
故不纳入 HTTP 路由契约，但前端摄像头信令与内嵌站 WS 会实际使用。

- ``/ha/webrtc-ws``：校验 ``auth_token`` Cookie + camera 访问限制，反代 HA ``/api/webrtc/ws``；
- ``/embed-proxy/<embedId>/*``：校验角色白名单后反代内嵌站 WebSocket（转发 Cookie / Origin / 子协议）。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from ..ha.media_stream import _camera_license_allows
from ..router import NestRouter
from ...domains.proxy.ws_proxy import (
    EMBED_WS_HEARTBEAT_MS,
    bridge_websockets,
    build_ha_webrtc_ws_url,
    client_subprotocols,
    resolve_go2rtc_ws_user,
    resolve_ha_base_url,
    verify_embed_ws_auth,
)
from ...platform.core.http.embed_proxy_util import (
    build_embed_upstream_url,
    get_embed_upstream_origin,
    strip_homeos_cookies,
)
from ...platform.core.http.errors import BusinessException
from ...platform.core.http.websocket_transport import send_websocket_handshake
from ...platform.security.request_origin import browser_origin_allowed

logger = logging.getLogger("homeos.api.ws-proxy")

router = NestRouter(prefix="", tags=["realtime"])

#: Nest 侧对非法升级请求的 HTTP 状态码；ASGI 在 accept 前 close 会回 HTTP 403，
#: 此处用 4xxx 应用码保留语义（前端仅需感知「连接失败」）。
CLOSE_BAD_REQUEST = 4400
CLOSE_UNAUTHORIZED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_UNAVAILABLE = 1013


async def _reject(websocket: WebSocket, code: int) -> None:
    # 拒绝握手时客户端也可能已经走了：先交给 helper 收敛「对端先走」的三种形态，
    # 其余异常仍按「收尾动作失败无处可退」处理（保留原来的兜底语义）。
    try:
        await send_websocket_handshake(websocket.close(code=code), "websocket.close")
    except Exception:  # 拒绝握手时关闭 socket 是收尾动作，失败无处可退
        logger.debug("_reject 忽略异常", exc_info=True)


@router.websocket("/ha/webrtc-ws")
async def ha_webrtc_ws(websocket: WebSocket) -> None:
    """HA go2rtc WebRTC 信令同源反代。"""
    app = websocket.app
    # 与 go2rtc / runtime 两条通道一致：握手先验来源。缺这道校验时，
    # 只要会话 Cookie 被带到跨站 WS 上（Cookie 策略放宽、同站不同端口、
    # 或非浏览器客户端拿着被窃 Cookie），信令就能被第三方页面驱动。
    if not browser_origin_allowed(websocket, websocket=True):
        await _reject(websocket, CLOSE_FORBIDDEN)
        return
    entity_id = (websocket.query_params.get("entity_id") or "").strip()
    token = (websocket.query_params.get("token") or "").strip()
    if not entity_id.startswith("camera.") or not token:
        await _reject(websocket, CLOSE_BAD_REQUEST)
        return

    user = await asyncio.to_thread(resolve_go2rtc_ws_user, app, websocket.headers.get("cookie"), entity_id)
    if user is None:
        await _reject(websocket, CLOSE_UNAUTHORIZED)
        return

    # 摄像头信令同样是安防增量：只买基础 `api` 码的租约不能从这里拿到摄像头流。
    # HTTP 媒体代理（`_guard_media_request`）与 `/go2rtc/ws` 都有这道判定，
    # 原生 WS 通道也必须查 —— 同一条边界不能因为通道不同而不同。
    if not await _camera_license_allows(websocket):
        await _reject(websocket, CLOSE_FORBIDDEN)
        return

    ha_url = await resolve_ha_base_url(app)
    if not ha_url.strip():
        await _reject(websocket, CLOSE_UNAVAILABLE)
        return

    if not await send_websocket_handshake(websocket.accept(), "websocket.accept"):
        return
    upstream = build_ha_webrtc_ws_url(ha_url, entity_id, token)
    try:
        await bridge_websockets(
            websocket,
            upstream,
            on_close=lambda exc: logger.debug("go2rtc WS 反代已关闭: %s", exc or "正常"),
        )
    except WebSocketDisconnect:
        pass


@router.websocket("/embed-proxy/{embed_id}")
async def embed_proxy_ws_root(websocket: WebSocket, embed_id: str) -> None:
    await _embed_proxy_ws(websocket, embed_id, "/")


@router.websocket("/embed-proxy/{embed_id}/{sub_path:path}")
async def embed_proxy_ws(websocket: WebSocket, embed_id: str, sub_path: str) -> None:
    await _embed_proxy_ws(websocket, embed_id, f"/{sub_path.lstrip('/')}")


async def _embed_proxy_ws(websocket: WebSocket, embed_id: str, sub_path: str) -> None:
    """内嵌页 WebSocket 同源反代（对齐 Nest ``attachEmbedWsProxy``）。"""
    app = websocket.app
    cookie_name = getattr(getattr(app.state, "settings", None), "cookie_name", None) or "auth_token"
    token = websocket.cookies.get(cookie_name)

    def _authorize() -> bool:
        with app.state.database.session_factory() as session:
            return verify_embed_ws_auth(token, session)

    # 来源与会话两个条件合成一个分支（圈复杂度不因新增校验而上升）。
    # Origin 校验是跨站 WebSocket 劫持的第一道闸门：现在浏览器还有 SameSite=Lax 兜底，
    # 但那是 Cookie 策略而不是这里的校验 —— 一旦放宽 Cookie 或出现同主机（同站、
    # 不同端口）来源，缺这道校验就直接可利用。
    authorized = await asyncio.to_thread(_authorize)
    origin_ok = browser_origin_allowed(websocket, websocket=True)
    if not authorized or not origin_ok:
        await _reject(websocket, CLOSE_UNAUTHORIZED if not authorized else CLOSE_FORBIDDEN)
        return

    embed_id = (embed_id or "").strip()
    if not embed_id:
        await _reject(websocket, CLOSE_BAD_REQUEST)
        return
    target_path = sub_path if sub_path.startswith("/") else f"/{sub_path}"

    embed_proxy: Any = getattr(app.state, "embed_proxy", None)
    if embed_proxy is None:
        await _reject(websocket, CLOSE_NOT_FOUND)
        return
    try:
        embed_base = embed_proxy.resolve_embed_base_url(embed_id)
    except BusinessException:
        await _reject(websocket, CLOSE_NOT_FOUND)
        return
    if not embed_base:
        await _reject(websocket, CLOSE_NOT_FOUND)
        return

    http_url = build_embed_upstream_url(embed_base, target_path, _search(websocket))
    upstream = _to_ws_scheme(http_url)

    headers: dict[str, str] = {"origin": get_embed_upstream_origin(embed_base)}
    settings = getattr(websocket.app.state, "settings", None)
    forwarded_cookie = strip_homeos_cookies(
        websocket.headers.get("cookie"),
        extra_private=(
            str(getattr(settings, "cookie_name", "") or ""),
            str(getattr(settings, "csrf_cookie_name", "") or ""),
        ),
    )
    if forwarded_cookie:
        headers["cookie"] = forwarded_cookie
    user_agent = websocket.headers.get("user-agent")
    if user_agent:
        headers["user-agent"] = user_agent

    protocols = client_subprotocols(websocket.headers.get("sec-websocket-protocol"))
    if not await send_websocket_handshake(
        websocket.accept(subprotocol=protocols[0] if protocols else None), "websocket.accept"
    ):
        return
    try:
        await bridge_websockets(
            websocket,
            upstream,
            headers=headers,
            subprotocols=protocols,
            heartbeat_ms=EMBED_WS_HEARTBEAT_MS,
            on_close=lambda exc: logger.debug("内嵌页 WS 反代已关闭: %s", exc or "正常"),
        )
    except WebSocketDisconnect:
        pass


def _search(websocket: WebSocket) -> str:
    query = websocket.url.query
    return f"?{query}" if query else ""


def _to_ws_scheme(url: str) -> str:
    lowered = url.lower()
    if lowered.startswith("https:"):
        return "wss:" + url[len("https:") :]
    if lowered.startswith("http:"):
        return "ws:" + url[len("http:") :]
    return url


__all__ = ["router"]
