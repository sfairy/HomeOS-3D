#!/usr/bin/env python3
"""media_ticket、apple_tv_remote、upload_stream 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：media_ticket, apple_tv_remote, upload_stream。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from _selftest_harness import report


def _media_ticket() -> None:
    """媒体票据作用域自检：票据只能是「媒体通道」的短凭据，不能变成全 API 的 Bearer。

    ## 为什么需要它

    ``?ticket=`` 是为 ``<img>`` / MJPEG / SSE 无法携带自定义头而设的通道。票据解析出来的
    是**原始会话令牌**：如果它在任意受保护路由上都被接受，那么一次 URL 泄露（反代日志、
    截图、粘贴链接）就在票据有效期内等于交出了管理员会话，还能顺带续期成 30 天 Cookie。
    ``authenticate_session`` 现在只对媒体路径认票据、且不回写 Cookie —— 本自检钉住这条边界。
    """


    import time

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.platform.security.media_ticket import (
        MEDIA_TICKET_PATH_PREFIXES,
        clear_tickets,
        issue_ticket,
        resolve_ticket,
        ticket_path_allowed,
    )

    MEDIA_PATHS = (
        "/api/camera_proxy/camera.front/0",
        "/api/camera_proxy_stream/camera.front/0",
        "/api/image_proxy/image.avatar",
        "/api/media_player_proxy/media_player.living",
        "/api/hls/abc/index.m3u8",
        "/api/camera_hls/camera.front",
    )

    NON_MEDIA_PATHS = (
        "/api/v1/entities",
        "/api/v1/entities/batch/area",
        "/api/v1/ha/services/call",
        "/api/v1/security-panel/disarm",
        "/api/v1/backups/restore",
        "/api/v1/auth/me",
        "/api/v1/mcp",
        "/",
    )


    def test_media_paths_allowed() -> None:
        for path in MEDIA_PATHS:
            check(f"媒体路径可用票据：{path}", ticket_path_allowed(path) is True)


    def test_non_media_paths_rejected() -> None:
        for path in NON_MEDIA_PATHS:
            check(f"非媒体路径拒绝票据：{path}", ticket_path_allowed(path) is False)


    def test_prefixes_never_widen_to_api_v1() -> None:
        """前缀表里不允许出现业务前缀：``/api/v1/`` 一旦进来就等于全 API 放行。"""
        for prefix in MEDIA_TICKET_PATH_PREFIXES:
            check(f"前缀不是业务前缀：{prefix}", not prefix.startswith("/api/v1/"), prefix)


    def test_issue_and_resolve() -> None:
        clear_tickets()
        ticket = issue_ticket("session-token")
        check("票据能解析回会话令牌", resolve_ticket(ticket) == "session-token")
        check("未知票据返回 None", resolve_ticket("nope") is None)
        check("空票据返回 None", resolve_ticket("") is None)
        clear_tickets()


    def test_expired_ticket_rejected() -> None:
        clear_tickets()
        ticket = issue_ticket("session-token", ttl=1)
        time.sleep(1.05)
        check("过期票据返回 None", resolve_ticket(ticket) is None)
        clear_tickets()


    def main() -> int:
        test_media_paths_allowed()
        test_non_media_paths_rejected()
        test_prefixes_never_widen_to_api_v1()
        test_issue_and_resolve()
        test_expired_ticket_rejected()
        report("媒体票据作用域")
        return 0
    main()


def _apple_tv_remote() -> None:
    """Apple TV 遥控通道自检。

    覆盖：
    - 遥控实体定位：platform=apple_tv 且 device_id 相同的 ``remote.*``，唯一命中才用；
    - 待机顺序：先 ``remote.send_command suspend`` 再 ``media_player.turn_off``；
    - 遥控实体状态 ``on → off`` 才标记 verified，拿不到确认返回 sent_unconfirmed；
    - 唤醒：先 ``remote.send_command wakeup`` 再 ``media_player.turn_on``；
    - 普通电视的待机请求被拒（待机对非 Apple TV 等于断电）。
    """


    import asyncio
    from types import SimpleNamespace
    from typing import Any

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.domains.device_profile.appletv import AppleTvMixin


    class FakeTools(AppleTvMixin):
        def __init__(
            self,
            *,
            kind: str = "apple_tv",
            remote_state: str = "on",
            turn_off_state: str = "off",
            remote_confirm: bool = True,
        ) -> None:
            self.calls: list[tuple[str, str, str, dict]] = []
            self._kind = kind
            self._states = {"media_player.living": "on", "remote.living": remote_state}
            self._turn_off_state = turn_off_state
            self._remote_confirm = remote_confirm

        def _entity_of(self, entity_id: str) -> dict[str, Any] | None:
            state = self._states.get(entity_id)
            return {"entity_id": entity_id, "state": state, "attributes": {}} if state else None

        def _profile_of(self, _entity_id: str) -> Any:
            return SimpleNamespace(kind=self._kind, confirmed=True, confidence=1.0)

        async def _call(self, domain: str, service: str, entity_id: str, data: dict) -> dict[str, Any]:
            self.calls.append((domain, service, entity_id, data))
            if service == "turn_off":
                self._states[entity_id] = self._turn_off_state
            if service == "send_command" and data.get("command") == ["suspend"] and self._remote_confirm:
                self._states[entity_id] = "off"
            return {"success": True, "verified": False}

        async def _sleep(self, _seconds: float) -> None:
            return None

        async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
            return [
                {"entity_id": "media_player.living", "platform": "apple_tv", "device_id": "dev-1"},
                {"entity_id": "remote.living", "platform": "apple_tv", "device_id": "dev-1"},
                {"entity_id": "remote.other", "platform": "apple_tv", "device_id": "dev-2"},
            ]


    tools = FakeTools()
    remote = asyncio.run(tools._find_apple_tv_remote("media_player.living"))
    check("唯一遥控实体", remote == "remote.living")

    # 两个遥控候选：不敢猜，返回空
    class TwoRemotes(FakeTools):
        async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
            return [
                {"entity_id": "media_player.living", "platform": "apple_tv", "device_id": "dev-1"},
                {"entity_id": "remote.a", "platform": "apple_tv", "device_id": "dev-1"},
                {"entity_id": "remote.b", "platform": "apple_tv", "device_id": "dev-1"},
            ]


    check("多个遥控候选不猜", asyncio.run(TwoRemotes()._find_apple_tv_remote("media_player.living")) == "")
    check("非本机 platform 不算", asyncio.run(FakeTools()._find_apple_tv_remote("media_player.other")) == "")

    # 待机：先遥控 suspend 再 turn_off，且确认后 verified
    tools = FakeTools(remote_state="on", turn_off_state="off")
    result = asyncio.run(tools.suspend_tv("media_player.living"))
    check("待机成功", result["success"] is True)
    check("待机命令顺序", [call[1] for call in tools.calls] == ["send_command", "turn_off"])
    check("遥控命令为 suspend", tools.calls[0][3]["command"] == ["suspend"])
    check("待机已确认", result["verified"] is True)

    # 遥控未掉电：仍返回 accepted 但标记未确认
    tools = FakeTools(remote_state="on", turn_off_state="off", remote_confirm=False)
    unconfirmed = asyncio.run(tools.suspend_tv("media_player.living"))
    check("未确认时标记 phase", unconfirmed.get("phase") == "sent_unconfirmed")

    # 普通电视：拒绝
    plain = FakeTools(kind="tv")
    rejected = asyncio.run(plain.suspend_tv("media_player.living"))
    check("非 Apple TV 拒绝待机", rejected["success"] is False and not plain.calls)

    # 唤醒：先 wakeup 再 turn_on
    wake_tools = FakeTools(remote_state="off")
    wake_tools._states["media_player.living"] = "off"


    async def fast_ready(_seconds: float) -> None:
        wake_tools._states["media_player.living"] = "on"


    wake_tools._sleep = fast_ready  # type: ignore[method-assign]
    error = asyncio.run(wake_tools._wake_tv("media_player.living", "YouTube"))
    check("唤醒成功", error is None)
    check("唤醒命令顺序", [call[1] for call in wake_tools.calls] == ["send_command", "turn_on"])
    check("遥控命令为 wakeup", wake_tools.calls[0][3]["command"] == ["wakeup"])

    def main() -> int:
        report("Apple TV 遥控")
        return 0
    main()


def _upload_stream() -> None:
    """流式上传落盘：成功、超限、空体、中断四条路径都必须「不留半截文件」。

    回归背景：图片 / 字体 / 装饰模型三类上传此前各写一段 ``async for chunk in
    request.stream``，边界语义各不相同：

    - 有的在 ``413`` 之前已经把超限那一段写进盘，只删了 ``path`` 却留下临时文件；
    - 有的把整份文件读进内存（32 MB 字体 + 并发 = 常驻内存被顶满）；
    - 客户端中途断开时没人清理，下次上传撞到残留文件就报「已存在」。

    收敛成 ``spool_upload``。这里钉住它的四条契约：
    1. 正常写入：字节数准确、目标存在、**没有**残留 ``.part``；
    2. 超限：抛 413，目标与临时文件都不存在；
    3. 空体：抛 422，目标不存在；
    4. 中断：异常原样上抛，目标与临时文件都不存在。
    """


    import asyncio
    import tempfile
    from pathlib import Path
    from typing import Any

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.src.platform.core.http.upload_stream import spool_upload


    class FakeRequest:
        """最小的「带 ``stream()`` 的请求」：只按块吐出给定字节。"""

        def __init__(self, chunks: list[bytes], *, fail_after: int | None = None) -> None:
            self._chunks = chunks
            self._fail_after = fail_after

        async def stream(self):
            for position, chunk in enumerate(self._chunks):
                if self._fail_after is not None and position >= self._fail_after:
                    raise ConnectionResetError("客户端断开")
                # 让出事件循环：真实上传会有多个 await 点，这里保持同样节奏。
                await asyncio.sleep(0)
                yield chunk


    def _residue(directory: Path) -> list[str]:
        """目录里除了我们期望的目标之外的所有文件（含 ``.part`` 临时文件）。"""
        return sorted(path.name for path in directory.iterdir())


    def _run(
        chunks: list[bytes], *, limit: int, fail_after: int | None = None, allow_empty: bool = False
    ) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as raw_directory:
            directory = Path(raw_directory)
            target = directory / "uploaded.bin"
            request = FakeRequest(chunks, fail_after=fail_after)

            async def go():
                return await spool_upload(request, target, limit=limit, allow_empty=allow_empty)

            outcome: dict[str, object] = {}
            try:
                result = asyncio.run(go())
                outcome["result"] = result
            except BaseException as error:
                outcome["error"] = error
            outcome["exists"] = target.exists()
            outcome["content"] = target.read_bytes() if target.exists() else b""
            outcome["residue"] = _residue(directory)
        return outcome


    def test_success() -> None:
        outcome = _run([b"abc", b"defg"], limit=1024)
        result = outcome.get("result")
        check("成功路径不抛错", result is not None, repr(outcome.get("error")))
        assert result is not None
        check("字节数等于实际写入", result.bytes_written == 7, str(result.bytes_written))
        check("目标文件存在", outcome["exists"] is True)
        check("内容完整", outcome["content"] == b"abcdefg", repr(outcome["content"]))
        check("没有临时文件残留", outcome["residue"] == ["uploaded.bin"], repr(outcome["residue"]))


    def test_limit() -> None:
        outcome = _run([b"x" * 8, b"y" * 8], limit=10)
        error = outcome.get("error")
        check("超限抛 HTTPException", isinstance(error, HTTPException), repr(error))
        assert isinstance(error, HTTPException)
        check("超限状态码 413", error.status_code == 413, str(error.status_code))
        check("超限文案带上限", "MB" in str(error.detail), str(error.detail))
        check("超限后目标不存在", outcome["exists"] is False)
        check("超限后无残留", outcome["residue"] == [], repr(outcome["residue"]))


    def test_empty() -> None:
        outcome = _run([], limit=1024)
        error = outcome.get("error")
        check("空体抛 HTTPException", isinstance(error, HTTPException), repr(error))
        assert isinstance(error, HTTPException)
        check("空体状态码 422", error.status_code == 422, str(error.status_code))
        check("空体后目标不存在", outcome["exists"] is False)
        check("空体后无残留", outcome["residue"] == [], repr(outcome["residue"]))


    def test_empty_allowed() -> None:
        outcome = _run([], limit=1024, allow_empty=True)
        result = outcome.get("result")
        check("允许空体时不抛错", result is not None, repr(outcome.get("error")))
        assert result is not None
        check("允许空体时字节数为 0", result.bytes_written == 0)
        check("允许空体时目标存在", outcome["exists"] is True)


    def test_interrupted() -> None:
        outcome = _run([b"a" * 4, b"b" * 4, b"c" * 4], limit=1024, fail_after=2)
        error = outcome.get("error")
        check("中断异常原样上抛", isinstance(error, ConnectionResetError), repr(error))
        check("中断后目标不存在", outcome["exists"] is False)
        check("中断后无残留", outcome["residue"] == [], repr(outcome["residue"]))


    def test_overwrite_existing() -> None:
        """覆盖已有文件：写成功之后才 replace，失败时旧文件必须原样保留。"""
        with tempfile.TemporaryDirectory() as raw_directory:
            directory = Path(raw_directory)
            target = directory / "keep.bin"
            target.write_bytes(b"old")

            async def go(chunks: list[bytes], limit: int):
                return await spool_upload(FakeRequest(chunks), target, limit=limit)

            asyncio.run(go([b"new"], 16))
            check("成功覆盖", target.read_bytes() == b"new", repr(target.read_bytes()))
            try:
                asyncio.run(go([b"z" * 32], 8))
            except HTTPException:
                pass
            check("失败时旧文件保持原样", target.read_bytes() == b"new", repr(target.read_bytes()))
            check("失败时无残留", _residue(directory) == ["keep.bin"], repr(_residue(directory)))


    def main() -> int:
        test_success()
        test_limit()
        test_empty()
        test_empty_allowed()
        test_interrupted()
        test_overwrite_existing()
        report("流式上传落盘")
        return 0
    main()


def main() -> int:
    _media_ticket()
    _apple_tv_remote()
    _upload_stream()
    report("媒体与上传")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
