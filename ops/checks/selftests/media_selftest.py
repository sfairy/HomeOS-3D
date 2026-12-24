#!/usr/bin/env python3
"""media_ticket、apple_tv_remote、upload_stream 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：media_ticket, apple_tv_remote, upload_stream。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _media_ticket() -> None:
    """媒体票据作用域自检：票据只能是「媒体通道」的短凭据，不能变成全 API 的 Bearer。

    ## 为什么需要它

    ``?ticket=`` 是为 ``<img>`` / MJPEG / SSE 无法携带自定义头而设的通道。票据解析出来的
    是**原始会话令牌**：如果它在任意受保护路由上都被接受，那么一次 URL 泄露（反代日志、
    截图、粘贴链接）就在票据有效期内等于交出了管理员会话，还能顺带续期成 30 天 Cookie。
    ``authenticate_session`` 现在只对媒体路径认票据、且不回写 Cookie —— 本自检钉住这条边界。
    """


    import time

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.security.media_ticket import (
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

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.devices.device_profile.appletv import AppleTvMixin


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

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.api.platform.http.upload_stream import spool_upload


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


def _media_scene() -> None:
    """影音场景编排自检：预设表、单步并发、步骤顺序、失败聚合、未知预设兼容。

    回归背景：``apply_scene`` 原本是七个 ``elif`` 分支，每个分支里对灯光/播放器逐台
    ``await``——十几台设备就要排十几轮往返。改成「预设表 + 单步并发」之后，
    这里钉住五条契约，任何一条破了都说明表项或并发语义写错了：

    1. ``PRESETS`` 与 ``PRESET_PLANS`` 一一对应（新增预设不许只改一处）；
    2. 步骤顺序就是语义：睡眠先暂停媒体再关灯，派对先调音量再 join；
    3. 单步内部确有并发，且同时在飞不超过 ``MEDIA_SCENE_CONCURRENCY``；
    4. 部分设备失败时 ``ok`` 为 false，失败项按设备顺序返回，播放器快照保序；
    5. 未知预设保持旧行为：不下发、不报错，仍返回播放器快照。
    """

    import asyncio
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.media.lifestyle.media_scene import (
        MEDIA_SCENE_CONCURRENCY,
        PRESET_PLANS,
        PRESETS,
        MediaSceneService,
    )

    class FakeHa:
        """记录调用与「同时在飞峰值」的 HA 替身。"""

        def __init__(
            self,
            *,
            fail: set[str] | None = None,
            states: dict[str, dict[str, Any]] | None = None,
            entities: list[str] | None = None,
        ) -> None:
            self.calls: list[tuple[str, str, str, dict[str, Any]]] = []
            self.inflight = 0
            self.max_inflight = 0
            self._fail = fail or set()
            self._states = states or {}
            self._entities = entities or []

        async def call_service(
            self, domain: str, service: str, entity_id: str, data: dict[str, Any]
        ) -> None:
            self.calls.append((domain, service, entity_id, dict(data)))
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
            try:
                # 让出两次事件循环：串行实现永远看到 inflight==1，并发实现才会出现峰值 >1。
                await asyncio.sleep(0)
                await asyncio.sleep(0)
                if entity_id in self._fail:
                    raise RuntimeError(f"HA 拒绝 {entity_id}")
            finally:
                self.inflight -= 1

        async def fetch_entities_by_domain(self, _domain: str) -> list[dict[str, Any]]:
            return [{"entity_id": entity_id} for entity_id in self._entities]

        async def fetch_entity_state(self, entity_id: str) -> dict[str, Any] | None:
            return self._states.get(entity_id)

    class FakeConfig:
        def get(self, _key: str, default: Any = None) -> Any:
            return default

        async def update(self, _values: dict[str, Any]) -> None:
            return None

    def run(ha: FakeHa, preset: str, opts: dict[str, Any]) -> dict[str, Any]:
        service = MediaSceneService(ha, FakeConfig())
        return asyncio.run(service.apply_scene(preset, opts))

    def player_states(players: list[str]) -> dict[str, dict[str, Any]]:
        return {
            player: {
                "entity_id": player,
                "state": "playing",
                "attributes": {"media_title": "片头", "volume_level": 0.4},
            }
            for player in players
        }

    lights = ["light.a", "light.b", "light.c"]
    players = ["media_player.a", "media_player.b"]

    # 预设表与下发计划一一对应
    check(
        "每个预设都有下发计划",
        [preset["id"] for preset in PRESETS] == list(PRESET_PLANS),
        repr(list(PRESET_PLANS)),
    )

    # 观影：先灯光后播放器，动作文案不变，玩家状态保序
    ha = FakeHa(states=player_states(players))
    movie = run(ha, "movie", {"lights": lights, "mediaPlayers": players})
    check("观影 ok", movie["ok"] is True, repr(movie.get("errors")))
    check("观影动作文案", movie["actions"] == ["灯光调暗至10%", "媒体音量50%"], repr(movie["actions"]))
    check("观影调用总数", len(ha.calls) == 5, str(len(ha.calls)))
    check(
        "先灯光后播放器",
        [call[0] for call in ha.calls] == ["light"] * 3 + ["media_player"] * 2,
        repr([call[0] for call in ha.calls]),
    )
    check(
        "灯光亮度 10",
        all(call[3].get("brightness_pct") == 10 for call in ha.calls if call[0] == "light"),
    )
    check("播放器状态保序", [state["entity_id"] for state in movie["playerStates"]] == players)
    check("确实并发而不是串行", ha.max_inflight >= 2, str(ha.max_inflight))

    # 睡眠：先暂停媒体再关灯（步骤顺序即语义）
    ha = FakeHa()
    run(ha, "sleep", {"lights": lights, "mediaPlayers": players})
    check(
        "睡眠先暂停媒体",
        [call[1] for call in ha.calls[: len(players)]] == ["media_pause"] * len(players),
        repr([call[1] for call in ha.calls]),
    )
    check(
        "睡眠后关灯",
        [call[1] for call in ha.calls[len(players) :]] == ["turn_off"] * len(lights),
        repr([call[1] for call in ha.calls]),
    )

    # 派对：先调音量，再 join（而不是先 join）
    ha = FakeHa()
    party = run(ha, "party", {"lights": lights, "mediaPlayers": players})
    check(
        "派对动作含多房间同步",
        party["actions"] == ["灯光全亮+流光", "媒体音量70%", "多房间同步"],
        repr(party["actions"]),
    )
    check("派对最后一步是 join", ha.calls[-1][1] == "join", repr(ha.calls[-1]))
    check("join 指定主/从播放器", ha.calls[-1][3] == {"group_members": players[1:]}, repr(ha.calls[-1][3]))

    # 并发上限：20 台灯时峰值正好是上限，绝不超过
    many_lights = [f"light.x{index}" for index in range(20)]
    ha = FakeHa()
    run(ha, "movie", {"lights": many_lights, "mediaPlayers": []})
    check(
        "并发峰值不超过上限",
        ha.max_inflight <= MEDIA_SCENE_CONCURRENCY,
        str(ha.max_inflight),
    )
    check("并发峰值用满上限", ha.max_inflight == MEDIA_SCENE_CONCURRENCY, str(ha.max_inflight))

    # 部分失败：ok=false，失败项按设备顺序，成功的仍然照做
    ha = FakeHa(fail={"light.b"})
    partial = run(ha, "music", {"lights": lights, "mediaPlayers": players})
    check("部分失败时 ok=false", partial["ok"] is False)
    check("失败项按设备顺序", [item["entityId"] for item in partial["errors"]] == ["light.b"])
    check("失败不影响其余设备", len(ha.calls) == 5, str(len(ha.calls)))

    # 未知预设：保持旧行为（不下发、不报错、仍返回快照）
    ha = FakeHa(states=player_states(players))
    unknown = run(ha, "no-such-preset", {"lights": lights, "mediaPlayers": players})
    check("未知预设仍 ok", unknown["ok"] is True, repr(unknown.get("errors")))
    check("未知预设无动作", unknown["actions"] == [], repr(unknown["actions"]))
    check("未知预设不下发", ha.calls == [], repr(ha.calls))
    check("未知预设仍返回快照", [state["entity_id"] for state in unknown["playerStates"]] == players)

    # 未指定播放器时按 domain 现查，且状态按现查顺序返回
    ha = FakeHa(entities=["media_player.z"], states=player_states(["media_player.z"]))
    auto = run(ha, "off", {"lights": []})
    check("自动发现播放器", auto["players"] == ["media_player.z"], repr(auto["players"]))
    check("关闭只关媒体设备", [call[1] for call in ha.calls] == ["turn_off"], repr(ha.calls))

    report("影音场景编排")


def main() -> int:
    _media_ticket()
    _apple_tv_remote()
    _upload_stream()
    _media_scene()
    report("媒体与上传")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
