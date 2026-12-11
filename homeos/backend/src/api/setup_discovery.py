"""首装向导：局域网 Home Assistant 发现（``/setup/discovery/*``）。

三件事：

- ``GET /subnets``：本机可扫描的私网网段（含 Docker Bridge 提示）；
- ``GET /homeassistant``：mDNS + 网段扫描，``format=sse`` 时逐条推送候选；
- ``POST /homeassistant/cancel``：按 ``scanId`` 取消进行中的扫描；
- ``POST /homeassistant/test-and-sync``：用发现的地址直接走既有 HA 连接保存链路。

扫描本身是「在内网里挨个连端口」，必须限流并只允许管理员 —— 否则任何登录账号
都能把中控当成内网扫描器用。
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from urllib.parse import urlsplit

from fastapi import Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict

from .router import NestRouter
from ..api_payloads import HAConnectionInput
from ..dependencies import owner_only_user
from ..domains.setup.discovery import (
    HA_DEFAULT_PORT,
    discover,
    local_subnets,
    manager,
    normalize_subnet,
    probe_host,
)
from ..platform.core.http.errors import BusinessException, ErrorCode
from ..platform.security.limiter import rate_limit

logger = logging.getLogger("homeos.api.setup_discovery")

router = NestRouter(prefix="/setup/discovery", tags=["setup"])

#: 扫描限流：与参考实现一致（5 次/分钟/客户端）。SSE 只计一次，逐步推送不重复计数。
_SCAN_RATE_LIMIT = rate_limit(5, 60.0)

#: 单次扫描的 ``scanId`` 缺省值：前端没带时用它，取消接口的缺省值必须一致。
DEFAULT_SCAN_ID = "default"


class SyncRequest(BaseModel):
    """``test-and-sync`` 请求体：发现的地址 + 用户刚输入的令牌（可选）。"""

    model_config = ConfigDict(extra="ignore")

    baseUrl: Any = None
    accessToken: Any = None
    name: Any = None
    verifyTls: Any = None


def _parse_base(raw: Any) -> str | None:
    """只接受 http(s)、无凭据 / 查询串 / 片段的地址。"""
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        parsed = urlsplit(text)
    except ValueError:  # fmt: skip
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return None
    return text.rstrip("/")


def _scan_id(raw: Any) -> str:
    """扫描 ID：前端传来的原样使用（长度有界），缺省 ``default``。"""
    text = str(raw or "").strip()
    return text[:64] if text else DEFAULT_SCAN_ID


@router.get("/subnets")
async def list_subnets(_owner: Any = Depends(owner_only_user)) -> dict[str, Any]:
    """本机可扫描网段与 Docker Bridge 提示。"""
    subnets = local_subnets()
    is_bridge_only = bool(subnets) and all(item.is_bridge_or_virtual for item in subnets)
    return {
        "subnets": [item.to_dict() for item in subnets],
        "isBridgeOnly": is_bridge_only,
        "bridgeWarning": (
            "当前容器处于 Docker Bridge 模式，mDNS 组播与自动网段扫描可能受限，"
            "建议在引导中手动指定目标网段"
            if is_bridge_only
            else None
        ),
    }


@router.get("/homeassistant", dependencies=[Depends(_SCAN_RATE_LIMIT)])
async def discover_homeassistant(
    request: Request,
    subnet: str | None = None,
    format: str | None = None,
    force: str | None = None,
    scanId: str | None = None,
    _owner: Any = Depends(owner_only_user),
):
    """发现 HA：``format=sse`` 逐条推送候选，否则一次性返回。"""
    network = None
    if subnet:
        network = normalize_subnet(subnet)
        if network is None:
            raise BusinessException(
                ErrorCode.VALIDATION_FAILED,
                "subnet 须为私网 IPv4 网段（如 192.168.1.0/24），且主机数不超过 1024",
            )
    scan_id = _scan_id(scanId)
    force_scan = str(force or "").strip().lower() in ("1", "true", "yes")
    accepts_sse = "text/event-stream" in str(request.headers.get("accept") or "")
    if str(format or "").strip().lower() != "sse" and not accepts_sse:
        items = await discover(subnet=network, scan_id=scan_id, force=force_scan)
        return {"success": True, "total": len(items), "instances": items}

    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def emit(candidate: dict[str, Any]) -> None:
        # 扫描协程与 mDNS 解析都跑在同一事件循环里，直接入队是安全的。
        queue.put_nowait({"type": "candidate", "data": candidate})

    async def runner() -> None:
        try:
            items = await discover(
                subnet=network, scan_id=scan_id, on_candidate=emit, force=force_scan
            )
            await queue.put({"type": "done", "data": {"total": len(items), "instances": items}})
        except Exception as exc:  # 扫描失败也要把错误帧发出去，前端才能显示原因
            logger.warning("局域网发现失败: %s", exc)
            await queue.put({"type": "error", "data": {"message": str(exc)[:300] or "扫描异常"}})
        finally:
            await queue.put(None)

    task = asyncio.create_task(runner())

    async def event_stream():
        try:
            yield "retry: 3000\n\n"
            while True:
                item = await queue.get()
                if item is None:
                    break
                payload = json.dumps(item["data"], ensure_ascii=False)
                yield f"event: {item['type']}\ndata: {payload}\n\n"
        finally:
            # 客户端断开 / 生成器被关闭：立刻停掉后台扫描，别让它在没人看的时候继续跑。
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/homeassistant/cancel")
async def cancel_discovery(
    payload: dict[str, Any] | None = None,
    _owner: Any = Depends(owner_only_user),
) -> dict[str, Any]:
    """取消进行中的扫描（按 ``scanId`` 隔离，不影响别的标签页）。"""
    scan_id = _scan_id((payload or {}).get("scanId"))
    return {"ok": True, "cancelled": manager.cancel(scan_id)}


@router.post("/homeassistant/test-and-sync")
async def test_and_sync(
    payload: SyncRequest,
    request: Request,
    owner: Any = Depends(owner_only_user),
) -> dict[str, Any]:
    """探测发现的地址；带令牌时直接复用既有「保存 HA 连接」链路落库。"""
    base = _parse_base(payload.baseUrl)
    if not base:
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "baseUrl 须为 http(s) 地址")
    scheme = urlsplit(base).scheme
    port = urlsplit(base).port or (443 if scheme == "https" else HA_DEFAULT_PORT)
    host = urlsplit(base).hostname or ""
    # 指纹探测是明文 HTTP 会话：https 地址走它必然握手失败，
    # 会给出「地址不对」的假结论。https 交给下面的保存链路（那里的 TLS 探测是完整的）。
    if scheme == "http":
        probe = await probe_host(host, port)
        if probe is None:
            raise BusinessException(
                ErrorCode.SERVICE_UNAVAILABLE, "该地址没有响应 Home Assistant 的 /api/ 指纹，请确认端口与地址。"
            )
    token = str(payload.accessToken or "").strip()
    if not token:
        return {
            "success": True,
            "saved": False,
            "baseUrl": base,
            "message": (
                "已确认这是 Home Assistant，请填写访问令牌后保存连接。"
                if scheme == "http"
                else "请填写访问令牌后保存连接；保存时会走完整的 HTTPS 探测。"
            ),
        }
    name = str(payload.name or "").strip() or "Home Assistant"
    verify_tls = payload.verifyTls is not False
    # 延迟导入：保存链路的模块依赖面很大，放模块顶部会把「只查网段」也拖进这条链。
    from .ha import routes as ha_routes

    command = HAConnectionInput(
        baseUrl=base,
        accessToken=token,
        name=name[:128],
        verifyTls=verify_tls,
    )
    with request.app.state.database.session_factory() as session:
        result = await ha_routes.save_connection(command, request, session, owner)
    return {"success": True, "saved": True, **result}


__all__ = ["DEFAULT_SCAN_ID", "router"]
