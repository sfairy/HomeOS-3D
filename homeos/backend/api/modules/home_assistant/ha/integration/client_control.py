"""服务调用控制面：名册常量、超时策略、生成图片内联与 WS 命令辅助。

从 ``client.py`` 拆出「控制类请求」的策略部分（``WEBSOCKET_OPERATIONS`` 名册、
慢服务超时、``ai_task.generate_image`` 的 data URL 内联、unavailable 复核），
与 ``http_pool`` / ``control_pool`` / ``service_retry`` 同属控制链路家族。
"""

from __future__ import annotations

import base64
from typing import Any

import httpx

from .exceptions import HAClientError
from .service_retry import SLOW_SERVICE_TIMEOUT, remote_learning_timeout
from .....platform.home_assistant.response_states import iter_response_states

#: 走 HA **WebSocket 命令**（而不是 ``/api/services``）的操作。这些动作在 HA 里只有 WS 命令、没有同名服务；把它们统一收进:meth:`HAClient.call_service`，于是前端不需要知道"这个服务其实走 WS"。
WEBSOCKET_OPERATIONS: dict[tuple[str, str], str] = {
    ("calendar", "delete_event"): "calendar/event/delete",
    ("calendar", "update_event"): "calendar/event/update",
    ("todo", "move_item"): "todo/item/move",
    ("update", "release_notes"): "update/release_notes",
    ("media_player", "search_media"): "media_player/search_media",
    ("wake_word", "info"): "wake_word/info",
    ("stt", "info"): "stt/engine/list",
    ("radio_frequency", "info"): "radio_frequency/list",
}
#: 需要 ``?return_response`` 的服务：HA 只对列表里的服务返回响应体。
RESPONSE_SERVICES = frozenset(
    {
        # 语音转写：没有 ``?return_response`` 时 HA 不回 ``service_response``，调用方只能拿到空结果，表现恒为「识别失败：未返回文本」。
        ("stt", "speech_to_text"),
        ("todo", "get_items"),
        ("ai_task", "generate_data"),
        ("ai_task", "generate_image"),
        ("weather", "get_forecasts"),
        ("calendar", "get_events"),
        ("conversation", "process"),
        ("assist_satellite", "ask_question"),
        ("roborock", "get_vacuum_current_position"),
    }
)
#: 生成图片允许回传的最大字节数（再大就不是"预览"了）。
GENERATED_IMAGE_MAX_BYTES = 4194304
#: 生成图片允许的 MIME。
GENERATED_IMAGE_TYPES = frozenset({"image/gif", "image/png", "image/jpeg", "image/webp"})
#: 生成图片 URL 只允许 HA 自己的相对路径（防 SSRF / 路径穿越）。
GENERATED_IMAGE_PREFIXES = ("/ai_task/", "/media/", "/api/ai_task/")


def extended_service_timeout(domain: str, service: str, data: dict[str, Any]) -> float | None:
    """需要延长等待的服务返回其超时秒数；普通控制返回 ``None``。"""
    if (domain, service) == ("remote", "learn_command"):
        return remote_learning_timeout(data)
    if domain == "ai_task" or (domain, service) in {
        ("update", "install"),
        ("assist_satellite", "ask_question"),
    }:
        return SLOW_SERVICE_TIMEOUT
    return None


def _response_reports_unavailable(body: Any, entity_id: str) -> bool:
    """判断服务调用响应是否显示目标实体处于 ``unavailable``。

    HA 的 ``/api/services`` 对不可用实体同样返回 200，只是把该实体跳过。
    """
    if not entity_id:
        return False

    for state in iter_response_states(body):
        if not isinstance(state, dict) or state.get("entity_id") != entity_id:
            continue
        # 仅把 unavailable 视为失败：button/script 等实体的正常态就是 unknown，一律判失败会误伤合法调用。
        if str(state.get("state") or "").lower() == "unavailable":
            return True
    return False


async def inline_generated_image(base_url: str, client: httpx.AsyncClient, result: Any) -> Any:
    """把 ``ai_task.generate_image`` 返回的相对 URL 取成 ``data:`` URL。

    HA 只回一个 ``/ai_task/...`` 或 ``/media/...`` 路径：直接交给前端会要求浏览器
    带着 HA 令牌去取，等于把令牌暴露给页面。这里在服务端取回（限 4 MiB、
    只接受图片 MIME），转成 base64 塞回响应。
    """
    generated = result.get("service_response", {}) if isinstance(result, dict) else {}
    image_url = generated.pop("url", None) if isinstance(generated, dict) else None
    if (
        not isinstance(image_url, str)
        or not image_url.startswith(GENERATED_IMAGE_PREFIXES)
        or ".." in image_url
        or "\\" in image_url
    ):
        raise HAClientError("Home Assistant 未返回可读取的生成图片。")
    async with client.stream("GET", f"{base_url}{image_url}") as picture:
        picture.raise_for_status()
        mime = picture.headers.get("content-type", "").split(";")[0].strip().lower()
        if mime not in GENERATED_IMAGE_TYPES:
            raise HAClientError("生成结果不是可显示的图片。")
        content = bytearray()
        async for chunk in picture.aiter_bytes():
            content.extend(chunk)
            if len(content) > GENERATED_IMAGE_MAX_BYTES:
                raise HAClientError("生成图片超过预览大小限制。")
    generated["image"] = f"data:{mime};base64," + base64.b64encode(content).decode("ascii")
    return result