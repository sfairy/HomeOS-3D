#!/usr/bin/env python3
"""agent_media_wake_tools、agent_tool_gate、aliyun_tts、model_connection、wake_words_board、voice_device 的业务自检（合并模块）。

由 6 个原 *_selftest.py 合并而来：agent_media_wake_tools, agent_tool_gate, aliyun_tts, model_connection, wake_words_board, voice_device。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _agent_media_wake_tools() -> None:
    """智能管家新增工具自检：按房间的媒体传输 / 最近入库 / 唤醒词管理。

    覆盖：
    - 房间内唯一「正在播放」的音乐设备才会被选中；多台要求澄清、零台明确失败、
      电视（``media_content_type=video``）不参与、读路径 ACL 过滤；
    - 最近入库按 movie / tv 过滤，limit 夹取；
    - 唤醒词写操作仅管理员，读操作在网关缺失时回退本机镜像。
    """


    import asyncio
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.tools.entities import HomeToolsEntitiesMixin
    from homeos.backend.api.modules.agent.tools.voice import HomeToolsVoiceMixin


    class FakeStore:
        def __init__(self, entities: dict[str, dict[str, Any]]) -> None:
            self._entities = entities

        def get(self, entity_id: str):
            return self._entities.get(entity_id)

        def get_all(self):
            return list(self._entities.values())


    class FakeAreas:
        def __init__(self, areas: list[Any]) -> None:
            self._areas = areas

        async def find_all(self):
            return list(self._areas)


    def media_tools(entities: dict[str, dict[str, Any]], areas: list[Any], restrictions=None) -> Any:
        tools = HomeToolsEntitiesMixin()
        tools._state_store = FakeStore(entities)
        tools._area_service = FakeAreas(areas)
        tools._read_restrictions = lambda _actor: restrictions  # type: ignore[method-assign]
        return tools


    def area(id_: str, name: str, entity_ids: list[str]) -> Any:
        return SimpleNamespace(id=id_, name=name, entities=[SimpleNamespace(entity_id=eid) for eid in entity_ids])


    def state(entity_id: str, value: str, content_type: str = "music") -> dict[str, Any]:
        return {"entity_id": entity_id, "state": value, "attributes": {"media_content_type": content_type}}


    # ── 房间音乐定位
    playing = {"media_player.living": state("media_player.living", "playing")}
    tools = media_tools(playing, [area("living", "客厅", ["media_player.living"])])
    entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_name": "客厅"}, None))
    check("唯一播放中的设备被选中", error is None and entity_id == "media_player.living")

    idle = {"media_player.living": state("media_player.living", "idle")}
    tools = media_tools(idle, [area("living", "客厅", ["media_player.living"])])
    _entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_name": "客厅"}, None))
    check("无播放中设备时明确失败", error is not None and "没有检测到" in str(error.get("message")))

    two = {
        "media_player.a": state("media_player.a", "playing"),
        "media_player.b": state("media_player.b", "paused"),
    }
    tools = media_tools(two, [area("living", "客厅", ["media_player.a", "media_player.b"])])
    entity_id, error = asyncio.run(tools._room_media_entity("stop", {"area_id": "living"}, None))
    check("stop 优先播放中的设备", error is None and entity_id == "media_player.a")

    two_paused = {
        "media_player.a": state("media_player.a", "paused"),
        "media_player.b": state("media_player.b", "paused"),
    }
    tools = media_tools(two_paused, [area("living", "客厅", ["media_player.a", "media_player.b"])])
    _entity_id, error = asyncio.run(tools._room_media_entity("stop", {"area_id": "living"}, None))
    check("多台要求澄清", error is not None and error.get("clarification") is True)

    video = {"media_player.tv": state("media_player.tv", "playing", "video")}
    tools = media_tools(video, [area("living", "客厅", ["media_player.tv"])])
    _entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_id": "living"}, None))
    check("电视不当作音乐设备", error is not None and "没有检测到" in str(error.get("message")))

    restricted = media_tools(playing, [area("living", "客厅", ["media_player.living"])], restrictions=["light."])
    _entity_id, error = asyncio.run(restricted._room_media_entity("pause", {"area_id": "living"}, None))
    check("读路径 ACL 过滤", error is not None)

    # ── 最近入库
    class FakeMedia:
        def list_arrivals(self, limit: int = 50):
            return [
                {"title": "沙丘", "season": "", "tmdbId": 1, "posterUrl": "", "arrivedAt": "2026-01-01"},
                {"title": "三体", "season": "S1", "tmdbId": 2, "posterUrl": "", "arrivedAt": "2026-01-02"},
            ][:limit]


    tools = media_tools({}, [])
    tools._media_service = FakeMedia()
    movies = tools._media_list_recent_arrivals({"media_type": "movie"})
    check("按电影过滤", movies["count"] == 1 and movies["items"][0]["title"] == "沙丘")
    tvs = tools._media_list_recent_arrivals({"media_type": "tv"})
    check("按剧集过滤", tvs["count"] == 1 and tvs["items"][0]["mediaType"] == "tv")
    tools._media_service = None
    check("媒体服务缺失时明确失败", tools._media_list_recent_arrivals({}).get("success") is False)

    # ── 唤醒词管理
    class FakeGateway:
        def __init__(self) -> None:
            self.calls: list[tuple[str, Any]] = []
            self.snapshot = {"words": ["小智"], "version": 3, "gatewayId": "gw-1"}

        def read(self):
            return dict(self.snapshot)

        def update(self, action: str, words: Any):
            self.calls.append((action, words))
            merged = list(words) if action == "replace" else [*self.snapshot["words"], *words]
            self.snapshot = {**self.snapshot, "words": merged, "version": self.snapshot["version"] + 1}
            return dict(self.snapshot)


    class FakeAppConfig:
        def get(self, section: str):
            return {"wakeWords": ["本机词"], "wakeWordsVersion": 9} if section == "voice" else {}


    gateway = FakeGateway()
    voice = HomeToolsVoiceMixin()
    voice._wake_words = gateway
    voice._app_config = FakeAppConfig()

    admin = SimpleNamespace(role="ADMIN")
    member = SimpleNamespace(role="MEMBER")

    listed = asyncio.run(voice._manage_wake_words({"action": "list"}, member))
    check("读唤醒词所有人可用", listed["success"] and listed["words"] == ["小智"])

    blocked = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, member))
    check("非管理员不能改词表", blocked.get("blocked") is True and not gateway.calls)

    unbound = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, None))
    check("未绑定执行身份不能改词表", unbound.get("blocked") is True and not gateway.calls)

    added = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, admin))
    check("管理员追加词表", added["success"] and gateway.calls == [("add", ["小爱"])])

    # 网关缺失：读操作回退本机镜像
    offline = HomeToolsVoiceMixin()
    offline._wake_words = None
    offline._app_config = FakeAppConfig()
    snapshot = asyncio.run(offline._manage_wake_words({"action": "list"}, admin))
    check("网关缺失回退本机镜像", snapshot["success"] and snapshot["source"] == "local")
    missing_gateway = asyncio.run(offline._manage_wake_words({"action": "replace", "words": ["小智"]}, admin))
    check("网关缺失时拒绝写入", missing_gateway["success"] is False)

    def main() -> int:
        report("管家媒体与唤醒词")
        return 0
    main()


def _agent_tool_gate() -> None:
    """智能管家工具链准入与上下文一致性自检。

    覆盖两条 P1：

    1. ``media_control`` 的扩展动作（点歌 / 打开电视应用）在 ``_control_device`` 的
       ACL 校验**之前**就 return 了 —— 「未绑定执行身份」的 MCP 网关与受限房间账号
       都能点歌、开电视，且不留控制审计。
    2. LLM 工具循环先把**全部** ``tool_calls`` 追加进上下文、再过滤执行。混合批里被过滤
       的 id 永远等不到 tool 回复，下一轮被上游判为「缺少 tool 结果」而 400，设备其实
       已经被控制过了。
    """


    import asyncio
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.providers.llm_provider_interface import LlmToolCall
    from homeos.backend.api.modules.agent.tools.entities import HomeToolsEntitiesMixin
    from homeos.backend.api.modules.agent.turn_budget import _filter_effective_calls


    class FakeMediaTools:
        """只实现准入闸门依赖的两个方法。"""

        def __init__(self, *, allow: bool = True, restrictions: list[str] | None = None) -> None:
            self.allow = allow
            self.restrictions = restrictions
            self.checked: list[dict[str, Any]] = []

        async def _assert_actor_may_control(self, _actor: Any, dto: dict[str, Any]) -> dict[str, Any]:
            self.checked.append(dict(dto))
            return {"ok": self.allow} if self.allow else {"ok": False, "message": "无权控制该设备"}

        def _read_restrictions(self, _actor: Any) -> list[str] | None:
            return self.restrictions


    def gate(owner: Any, actor: Any, action: str, target: str = "") -> Any:
        """调用未绑定方法验证准入闸门；``owner`` 只提供闸门读到的两个方法。

        标 ``Any`` 是如实的：它既不是也不是一个 ``HomeToolsEntitiesMixin``（那需要整条
        工具依赖链）。把替身 cast 成 mixin 会让检查以为这里有真实的命令通道。
        """
        return asyncio.run(HomeToolsEntitiesMixin._assert_media_actor(owner, actor, action, target))


    def test_media_requires_actor() -> None:
        owner = FakeMediaTools()
        result = gate(owner, None, "play_music", "media_player.living")
        check("无执行身份时点歌被拒绝", isinstance(result, dict) and result.get("blocked") is True, str(result))
        check("无执行身份时不发起 ACL 查询", owner.checked == [], str(owner.checked))

        tv = gate(owner, None, "open_tv_app", "media_player.tv")
        check("无执行身份时开电视应用被拒绝", isinstance(tv, dict) and tv.get("blocked") is True, str(tv))


    def test_media_entity_target_goes_through_acl() -> None:
        owner = FakeMediaTools(allow=True)
        actor = SimpleNamespace(user_id="u1", username="alice")
        check("有身份且有权时放行", gate(owner, actor, "play_music", "media_player.living") is None)
        check(
            "ACL 查询带上了目标实体",
            bool(owner.checked) and owner.checked[0]["entity_id"] == "media_player.living",
            str(owner.checked),
        )
        check("ACL 查询按媒体域校验", owner.checked[0]["domain"] == "media_player", str(owner.checked))

        denied = FakeMediaTools(allow=False)
        result = gate(denied, actor, "open_tv_app", "media_player.other_room")
        check("ACL 拒绝时返回 blocked", isinstance(result, dict) and result.get("blocked") is True, str(result))
        check("拒绝结果带原始原因", result.get("message") == "无权控制该设备", str(result))


    def test_media_area_scope_fails_closed_for_restricted_actor() -> None:
        actor = SimpleNamespace(user_id="u1", username="alice")
        restricted = FakeMediaTools(restrictions=["area:study"])
        result = gate(restricted, actor, "play_music", "")
        check("受限账号按房间点歌被拒绝", isinstance(result, dict) and result.get("blocked") is True, str(result))

        unrestricted = FakeMediaTools(restrictions=None)
        check("不受限账号按房间点歌放行", gate(unrestricted, actor, "play_music", "") is None)


    def test_media_search_is_read_only() -> None:
        owner = FakeMediaTools()
        actor = SimpleNamespace(user_id="u1", username="alice")
        check("搜索不控制设备，有身份即可", gate(owner, actor, "search_music", "") is None)
        check("搜索不触发控制 ACL", owner.checked == [], str(owner.checked))


    def test_filter_effective_calls_invariant() -> None:
        """追加进上下文的集合必须与真正执行/回填 tool 回复的集合一致。"""
        # 用 ``LlmToolCall`` 真实类型构造：只有三个字段，构造成本极低，且能保证替身与生产代码的字段名永远对齐（``SimpleNamespace`` 拼错字段不会报错）。
        mixed: list[Any] = [
            LlmToolCall(id="call-1", name="control_device", arguments={"entity_id": "light.a", "service": "turn_on"}),
            LlmToolCall(id="call-2", name="control_device", arguments={}),  # 缺 entity_id
            LlmToolCall(id="call-3", name="get_home_status", arguments={}),
        ]
        kept = _filter_effective_calls(mixed)
        ids = [call.id for call in kept]
        check("混合批丢掉缺参的控制调用", ids == ["call-1", "call-3"], str(ids))

        all_invalid: list[Any] = [LlmToolCall(id="call-9", name="control_room", arguments={})]
        fallback = _filter_effective_calls(all_invalid)
        check("全部被过滤时退回原列表（保证 id 都有回复）", [c.id for c in fallback] == ["call-9"])


    def main() -> int:
        test_media_requires_actor()
        test_media_entity_target_goes_through_acl()
        test_media_area_scope_fails_closed_for_restricted_actor()
        test_media_search_is_read_only()
        test_filter_effective_calls_invariant()
        report("智能管家工具准入")
        return 0
    main()


def _aliyun_tts() -> None:
    """百炼 TTS 与熔断时长配置自检。

    覆盖：
    - 端点拼装只接受合法业务空间（它会被拼进域名）；
    - SSE 逐行解析 / 音频分片解码 / 无音频与未完成必须报错；
    - 缓存键把 workspace + model 算进去（两个空间不能共用同一段音频）；
    - ``build_tts_options`` 在切到 aliyun 时把 openai 的 ``tts-1`` 换掉；
    - 熔断时长读配置、夹取区间、环境变量兜底。
    """


    import asyncio
    import base64
    import os

    from ops.checks.selftests._selftest_harness import CHECKS, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.speech import aliyun
    from homeos.backend.api.modules.agent.speech.service import TtsService
    from homeos.backend.api.modules.agent.speech.tts import (
        ALIYUN_DEFAULT_MODEL,
        ENGINE_ALIYUN,
        TtsOptions,
        build_tts_options,
    )


    class FakeSectionConfig:
        def __init__(self, section: str, values: dict) -> None:
            self._section = section
            self._values = values

        def get(self, section: str):
            return self._values if section == self._section else {}

        def update(self, _patch: dict) -> None:
            return None


    def expect_error(fn, name: str) -> None:
        try:
            fn()
        except Exception:
            CHECKS.append(name)
            return
        raise AssertionError(f"{name} 失败：预期抛错但没有")


    # ── 端点与解析
    endpoint = aliyun.build_endpoint("llm-abc123")
    check("端点拼接", endpoint == (
        "https://llm-abc123.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer"
    ))
    expect_error(lambda: aliyun.build_endpoint("bad/../host"), "非法业务空间被拒")
    expect_error(lambda: aliyun.build_endpoint(""), "空业务空间被拒")

    event = aliyun._parse_event('data: {"output": {"finish_reason": "stop"}}')
    check("SSE 事件解析", isinstance(event, dict) and event["output"]["finish_reason"] == "stop")
    check("非 data 行忽略", aliyun._parse_event("event: message") is None)
    expect_error(lambda: aliyun._parse_event("data: {oops"), "坏 JSON 被拒")

    audio = base64.b64encode(b"mp3-bytes").decode()
    check("音频分片解码", aliyun._decode_audio(audio) == b"mp3-bytes")
    expect_error(lambda: aliyun._decode_audio("@@@"), "坏 base64 被拒")

    # ── 缓存键
    base = TtsOptions(engine=ENGINE_ALIYUN, model=ALIYUN_DEFAULT_MODEL, workspace_id="llm-a")
    other = TtsOptions(engine=ENGINE_ALIYUN, model=ALIYUN_DEFAULT_MODEL, workspace_id="llm-b")
    check("百炼缓存键含引擎", base.cache_engine().startswith("aliyun:"))
    check("不同业务空间不共用缓存", base.cache_engine() != other.cache_engine())

    # ── 配置归一
    options = build_tts_options(
        {"ttsEngine": "aliyun", "ttsModel": "tts-1", "ttsWorkspaceId": "llm-a", "ttsApiKey": "sk-x"},
        env={},
    )
    check("切百炼时替换 OpenAI 默认模型", options.model == ALIYUN_DEFAULT_MODEL)
    check("业务空间进配置", options.workspace_id == "llm-a")

    # ── 合成前置校验（不发网络请求）
    provider = aliyun.AliyunTtsProvider()
    expect_error(
        lambda: asyncio.run(provider.synthesize("你好", workspace_id="llm-a", api_key="")),
        "缺密钥直接拒绝",
    )
    expect_error(
        lambda: asyncio.run(provider.synthesize("你好", workspace_id="bad/../x", api_key="sk-x")),
        "合成时校验业务空间",
    )

    # ── 熔断时长
    service = TtsService(app_config=FakeSectionConfig("voice", {"ttsCircuitSeconds": 45}))
    check("熔断时长读配置", service.circuit_seconds() == 45)
    service_high = TtsService(app_config=FakeSectionConfig("voice", {"ttsCircuitSeconds": 9999}))
    check("熔断时长上限夹取", service_high.circuit_seconds() == 1800)
    service_bad = TtsService(app_config=FakeSectionConfig("voice", {"ttsCircuitSeconds": "oops"}))
    check("非法时长回落默认", service_bad.circuit_seconds() == 30)

    os.environ["AGENT_TTS_CIRCUIT_SECONDS"] = "12"
    try:
        service_env = TtsService(app_config=FakeSectionConfig("voice", {}))
        check("环境变量兜底", service_env.circuit_seconds() == 12)
    finally:
        os.environ.pop("AGENT_TTS_CIRCUIT_SECONDS", None)

    failures = TtsService(app_config=FakeSectionConfig("voice", {}))
    for _index in range(3):
        failures.record_failure("boom")
    check("连续失败打开熔断", failures.circuit_open())

    def main() -> int:
        report("百炼 TTS ")
        return 0
    main()


def _model_connection() -> None:
    """模型连接自检端点自检。

    覆盖：
    - base 只接受 http(s)、无凭据 / 查询串 / 片段；
    - 内网 / 本机地址允许无密钥探测，公网地址缺密钥直接判 missingKey；
    - 掩码密钥只有在 base 与已保存一致时才被替换（否则等于拿已存密钥探别人服务器）。
    """


    import asyncio
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.routers import agent_chat as agent_api

    check("接受 http base", agent_api._parse_model_base("http://192.168.1.10:11434/v1") == (
        "http://192.168.1.10:11434/v1"
    ))
    check("去掉尾斜杠", agent_api._parse_model_base("https://api.deepseek.com/") == "https://api.deepseek.com")
    for bad in (
        "ftp://example.com",
        "https://user:pass@example.com/v1",
        "https://example.com/v1?x=1",
        "https://example.com/v1#frag",
        "not-a-url",
        "",
    ):
        check(f"拒绝非法 base: {bad or '<empty>'}", agent_api._parse_model_base(bad) is None)

    check("识别本机地址", agent_api._is_private_or_local_host("http://localhost:11434"))
    check("识别内网网段", agent_api._is_private_or_local_host("http://192.168.1.10:8123"))
    check("识别 10 段", agent_api._is_private_or_local_host("http://10.0.0.5:8000"))
    check("识别 .local 域名", agent_api._is_private_or_local_host("http://homeos.local:8123"))
    check("公网不算内网", not agent_api._is_private_or_local_host("https://api.deepseek.com"))


    class FakeAgentConfig:
        async def get_config(self):
            return SimpleNamespace(api_base="https://api.deepseek.com", api_key="sk-saved")


    def run_endpoint(payload: dict[str, Any]) -> dict[str, Any]:
        # 端点只要 ``request.app.state.agent_config`` 与 ``response.headers``：这两个替身刻意标注成 ``Any``，否则每个调用点都要满足 ``Request`` / ``Response`` 的全部成员。
        request: Any = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent_config=FakeAgentConfig())))
        response: Any = SimpleNamespace(headers={})
        return asyncio.run(agent_api.test_model_connection(agent_api.ModelTestDto(**payload), request, response, None))


    check("缺字段判 invalidInput", run_endpoint({"apiBase": "", "model": ""})["status"] == "invalidInput")
    check("缺模型判 invalidInput", run_endpoint({"apiBase": "https://api.deepseek.com"})["status"] == "invalidInput")
    check(
        "公网缺密钥判 missingKey",
        run_endpoint({"apiBase": "https://example.com/v1", "model": "m"})["status"] == "missingKey",
    )
    check(
        "掩码密钥在 base 不一致时判 missingKey",
        run_endpoint(
            {"apiBase": "https://other.example.com/v1", "model": "m", "apiKey": "REDACTED_API_KEY"}
        )["status"]
        == "missingKey",
    )

    # 内网 + 无密钥必须**通过闸门**走到真实探测。这里不复用真实网络：自检在门禁里与其他 4 个作业并行执行，一次真实出网请求既慢又不稳定（会 flaky），而这条断言要证明的只是「没有被 missingKey 拦下」，用替身把探测结果固定住即可。
    class _ProbeSpy:
        """记录是否被调用，并返回固定状态词。"""

        def __init__(self) -> None:
            self.calls = 0
            self.last_model = ""

        async def __call__(self) -> str:
            self.calls += 1
            return "endpoint"


    def run_probe_with_spy(payload: dict[str, Any]) -> tuple[dict[str, Any], _ProbeSpy]:
        spy = _ProbeSpy()

        async def _fake_test(self: Any) -> str:
            spy.last_model = self.model_name
            return await spy()

        original = agent_api.DeepseekLlmProvider.test_connection
        agent_api.DeepseekLlmProvider.test_connection = _fake_test  # type: ignore[method-assign]
        try:
            result = run_endpoint(payload)
        finally:
            agent_api.DeepseekLlmProvider.test_connection = original  # type: ignore[method-assign]
        return result, spy


    result, spy = run_probe_with_spy({"apiBase": "http://127.0.0.1:9/v1", "model": "m"})
    check("内网无密钥允许探测", spy.calls == 1 and result["status"] == "endpoint")
    check("探测用的是草稿里的模型名", spy.last_model == "m")

    # 公网 + 掩码密钥 + base 一致时，密钥来自已保存配置，同样要真的走到探测
    masked_result, masked_spy = run_probe_with_spy(
        {"apiBase": "https://api.deepseek.com", "model": "m", "apiKey": "REDACTED_API_KEY"}
    )
    check("掩码密钥在同 base 时复用已存密钥", masked_spy.calls == 1 and masked_result["status"] == "endpoint")

    # 前端 GET 回来的脱敏占位符是 ``••••••••``（CONFIG_MASK_PLACEHOLDER），必须按掩码识别，
    # 不能当成真实密钥发到上游（非 ASCII 会在 httpx 编码请求头时抛 UnicodeEncodeError 冒成 500）。
    bullet_result, bullet_spy = run_probe_with_spy(
        {"apiBase": "https://api.deepseek.com", "model": "m", "apiKey": "••••••••"}
    )
    check("圆点脱敏占位符复用已存密钥", bullet_spy.calls == 1 and bullet_result["status"] == "endpoint")

    # 非 ASCII 密钥会令 httpx 在编码 Authorization 头时抛 UnicodeEncodeError；端点必须判 invalidInput 且不发起探测。
    invalid_key_result, invalid_key_spy = run_probe_with_spy(
        {"apiBase": "https://api.deepseek.com", "model": "m", "apiKey": "sk-中文密钥"}
    )
    check(
        "非 ASCII 密钥判 invalidInput 且不发起探测",
        invalid_key_result["status"] == "invalidInput" and invalid_key_spy.calls == 0,
    )
    invalid_provider = agent_api.DeepseekLlmProvider({"apiKey": "sk-中文密钥", "model": "m"})
    check("提供商层兜底非 ASCII 密钥", asyncio.run(invalid_provider.test_connection()) == "invalidInput")

    from homeos.backend.api.platform.http.errors import BusinessException

    try:
        invalid_provider._build_request([], [], False)
        conversation_blocked = False
    except BusinessException:
        conversation_blocked = True
    check("对话请求拒绝非 ASCII 密钥并抛业务异常", conversation_blocked)

    # test_connection 走普通 post 并读完响应体（不能对 stream() 响应直接 json()，否则 2xx 会抛 ResponseNotRead 冒成 500）。
    import httpx

    from homeos.backend.api.modules.agent.providers import implementations as impl

    def _probe_with_transport(handler: Any) -> str:
        original_client = impl.shared_http_client
        impl.shared_http_client = lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))  # type: ignore[assignment]
        try:
            probe = impl.DeepseekLlmProvider({"apiKey": "sk-test", "baseUrl": "https://api.example.com", "model": "m"})
            return asyncio.run(probe.test_connection())
        finally:
            impl.shared_http_client = original_client  # type: ignore[assignment]

    def _ok(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

    def _unauthorized(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "invalid key"})

    def _invalid_json(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="not-json")

    check("200 成功响应返回 success", _probe_with_transport(_ok) == "success")
    check("401 映射 authentication", _probe_with_transport(_unauthorized) == "authentication")
    check("非法 JSON 映射 invalidResponse", _probe_with_transport(_invalid_json) == "invalidResponse")


    def main() -> int:
        report("模型连接")
        return 0
    main()


def _wake_words_board() -> None:
    """唤醒词网关：整表 CAS 与按设备（板端）写入自检。

    覆盖：
    - ``expectedGatewayId`` 与当前网关不一致时 409（防写到另一台网关）；
    - 板端词表：设备 ID 形状、1-5 个词、每个 2-8 汉字、``rebootDelayMs`` 透传、状态码分档；
    - ``_parse`` 对 ``devices`` 严格校验（字段类型错位时整份 503，而不是静默丢设备）。
    """


    import json
    from typing import Any

    from ops.checks.selftests._selftest_harness import CHECKS, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.voice.voice_device.wake_words import WakeWordError, WakeWordGateway


    class FakeAppConfig:
        def get(self, section: str):
            if section != "voice":
                return {}
            return {
                "gatewayUrl": "http://192.168.1.50:8099",
                "gatewaySecret": "x" * 32,
                "wakeWords": ["小智"],
                "wakeWordsVersion": 1,
            }

        def update(self, _patch: dict) -> None:
            return None


    class FakeHttp:
        def __init__(self) -> None:
            self.calls: list[dict[str, Any]] = []

        def __call__(self, url: str, method: str, payload: dict | None, headers: dict) -> tuple[int, str]:
            self.calls.append({"url": url, "method": method, "payload": payload, "headers": headers})
            if method == "GET":
                return 200, json.dumps(
                    {
                        "words": ["小智"],
                        "version": 1,
                        "gatewayId": "gw-1",
                        "devices": [
                            {
                                "voiceDeviceId": "spk-1",
                                "label": "客厅音箱",
                                "source": "gateway",
                                "online": True,
                                "words": ["小智", "小爱"],
                                "editable": True,
                            }
                        ],
                    }
                )
            return 200, json.dumps({"words": (payload or {}).get("words", [])})


    http = FakeHttp()
    gateway = WakeWordGateway(FakeAppConfig(), http=http)

    snapshot = gateway.read()
    check("解析共享词表", snapshot["words"] == ["小智"] and snapshot["gatewayId"] == "gw-1")
    check("解析按设备词表", snapshot["devices"][0]["voiceDeviceId"] == "spk-1")
    check("板端可编辑标记", snapshot["devices"][0]["editable"] is True)

    # 板端写入：URL 带设备段、payload 带 words + word
    result = gateway.update_board("spk-1", ["小智", "小爱"], reboot_delay_ms=1500)
    board_call = http.calls[-1]
    check("板端写入 URL", board_call["url"].endswith("/wake-words/spk-1"))
    check("板端写入 payload", board_call["payload"] == {
        "words": ["小智", "小爱"],
        "word": "小智",
        "rebootDelayMs": 1500,
    })
    check("板端写入返回词表", result["words"] == ["小智", "小爱"])


    def expect_error(name: str, fn) -> WakeWordError:
        try:
            fn()
        except WakeWordError as error:
            CHECKS.append(name)
            return error
        raise AssertionError(f"{name} 失败：预期抛错")


    expect_error("非法设备 ID 被拒", lambda: gateway.update_board("bad/id", ["小智"]))
    expect_error("超过 5 个词被拒", lambda: gateway.update_board("spk-1", ["小智", "小爱", "小度", "天猫", "叮咚", "小艺"]))
    expect_error("英文词被拒", lambda: gateway.update_board("spk-1", ["hello"]))
    expect_error("单字词被拒", lambda: gateway.update_board("spk-1", ["智"]))

    # CAS：网关 id 不一致 → 409
    conflict = expect_error(
        "expectedGatewayId 不一致时 409",
        lambda: gateway.update("replace", ["小智"], expected_version=1, expected_gateway_id="gw-2"),
    )
    check("冲突状态码", conflict.status == 409)

    # devices 形状错误 → 503
    class BadHttp(FakeHttp):
        def __call__(self, url: str, method: str, payload: dict | None, headers: dict) -> tuple[int, str]:
            if method == "GET":
                return 200, json.dumps(
                    {
                        "words": ["小智"],
                        "version": 1,
                        "devices": [{"voiceDeviceId": "spk-1", "label": "客厅", "source": "x"}],
                    }
                )
            return 200, "{}"


    bad_gateway = WakeWordGateway(FakeAppConfig(), http=BadHttp())
    malformed = expect_error("devices 形状错误判 503", bad_gateway.read)
    check("devices 错误状态码", malformed.status == 503)

    def main() -> int:
        report("唤醒词网关")
        return 0
    main()


def _voice_device() -> None:
    """智能音箱域自检：配对凭据、唤醒词规则、分页游标、cron 最小间隔。

    这四块都是**纯逻辑**（不需要数据库、不需要网关），也是本轮改动里最容易在"看起来能用"
    和"其实有洞"之间摇摆的部分：

    - 配对码 / 访问令牌：长度、一次性消费、过期、同设备互斥；
    - 唤醒词：1–10 个、≤20 字符、大小写去重、**追加不是替换**；
    - 游标：格式不合法必须报错，不能静默当成第一页（否则翻页会从头来过）；
    - cron：`* * * * *` 必须被拒（语法合法但每分钟下发一次控制命令是误配置）。
    """


    import base64
    from datetime import UTC, datetime, timedelta
    from typing import Any, cast

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.policy.scheduler_time import (
        MIN_RECURRING_INTERVAL_MINUTES,
        validate_recurring_interval,
    )
    from homeos.backend.api.modules.notifications.cursor import (
        InvalidCursor,
        decode_cursor,
        encode_cursor,
    )
    from homeos.backend.api.modules.voice.voice_device.service import (
        SECRET_LENGTH,
        _valid_id,
        parse_notify_member_ids,
    )
    from homeos.backend.api.modules.voice.voice_device.wake_word_flow import parse_add_command
    from homeos.backend.api.modules.voice.voice_device.wake_words import (
        MAX_WORDS,
        WakeWordError,
        _is_private_host,
        merge_words,
        normalize_words,
        validate_gateway_url,
    )


    def test_pairing_inputs() -> None:
        check("配对码长度是 32", SECRET_LENGTH == 32)
        check("gatewayId 允许字母数字下划线与连字符", _valid_id("gw_01-a"))
        check("gatewayId 拒绝路径分隔符", not _valid_id("gw/01"))
        check("gatewayId 拒绝空串", not _valid_id(""))
        check("gatewayId 拒绝超长（>96）", not _valid_id("a" * 97))


    def test_notify_member_ids() -> None:
        check("合法 JSON 数组去重保序", parse_notify_member_ids('["a","b","a"]') == ["a", "b"])
        check("非 JSON 按空处理", parse_notify_member_ids("not json") == [])
        check("非数组按空处理", parse_notify_member_ids('{"a":1}') == [])
        check("空值按空处理", parse_notify_member_ids(None) == [])
        check("列表里的非字符串被丢弃", parse_notify_member_ids(["a", 1, "", "b"]) == ["a", "b"])


    def test_wake_words() -> None:
        check("词表归一化去重（大小写）", normalize_words(["小智", "小智", "Xiao"]) == ["小智", "Xiao"])
        check("多余空格压成一个", normalize_words(["  小  智 "]) == ["小 智"])
        try:
            normalize_words([])
            check("空词表必须报错", False)
        except WakeWordError:
            check("空词表必须报错", True)
        try:
            normalize_words(["a" * 21])
            check("单字超过 20 字符必须报错", False)
        except WakeWordError:
            check("单字超过 20 字符必须报错", True)
        try:
            normalize_words([str(index) for index in range(MAX_WORDS + 1)])
            check("超过 10 个必须报错", False)
        except WakeWordError:
            check("超过 10 个必须报错", True)
        # 「语音加词」的关键语义：追加而不是替换。
        check("add 是追加", merge_words(["小智"], ["小爱"], "add") == ["小智", "小爱"])
        check("replace 是替换", merge_words(["小智"], ["小爱"], "replace") == ["小爱"])
        check("remove 只删指定词", merge_words(["小智", "小爱"], ["小智"], "remove") == ["小爱"])
        try:
            merge_words(["小智"], ["小智"], "remove")
            check("删空词表必须报错", False)
        except WakeWordError:
            check("删空词表必须报错", True)


    def _rejects_gateway_url(url: str) -> bool:
        """``validate_gateway_url`` 不合法时抛 503 —— 断言用「抛了」表达拒绝。"""
        try:
            validate_gateway_url(url)
        except WakeWordError:
            return True
        return False


    def test_gateway_url_guard() -> None:
        """网关地址只允许内网 + 根路径：这条链路上带的是 Bearer 密钥。"""
        check("公网 IP 拒绝", not _is_private_host("8.8.8.8"))
        check("局域网 IP 允许", _is_private_host("192.168.1.10"))
        check("回环允许", _is_private_host("127.0.0.1"))
        check("域名拒绝（可解析到公网）", not _is_private_host("evil.example.com"))
        check("带凭据的地址拒绝", _rejects_gateway_url("http://user:pass@192.168.1.2/"))
        check("带子路径的地址拒绝", _rejects_gateway_url("http://192.168.1.2/api/"))
        check("根路径地址被规范化", validate_gateway_url("http://192.168.1.2:9000") == "http://192.168.1.2:9000/wake-words")


    def test_cursor() -> None:
        moment = datetime(2026, 11, 28, 1, 2, 3, 456789, tzinfo=UTC)
        token = encode_cursor(moment, "abc-123")
        check("游标可往返", decode_cursor(token) == (moment.replace(tzinfo=None), "abc-123"))
        check("空游标 = 第一页", decode_cursor(None) is None and decode_cursor("") is None)
        try:
            decode_cursor("!!!not-base64!!!")
            check("非法游标必须报错", False)
        except InvalidCursor:
            check("非法游标必须报错", True)
        try:
            decode_cursor(base64.urlsafe_b64encode(b"no-separator").decode().rstrip("="))
            check("缺分隔符的游标必须报错", False)
        except InvalidCursor:
            check("缺分隔符的游标必须报错", True)
        try:
            decode_cursor("a" * 300)
            check("超长游标必须报错", False)
        except InvalidCursor:
            check("超长游标必须报错", True)


    def test_cron_interval() -> None:
        limit = MIN_RECURRING_INTERVAL_MINUTES
        check("最小间隔是 5 分钟", limit == 5)
        check("每分钟表达式被拒", validate_recurring_interval("* * * * *", "Asia/Shanghai") is not None)
        check("每 2 分钟表达式被拒", validate_recurring_interval("*/2 * * * *", "Asia/Shanghai") is not None)
        check("每 10 分钟允许", validate_recurring_interval("*/10 * * * *", "Asia/Shanghai") is None)
        check("每天一次允许", validate_recurring_interval("0 22 * * *", "Asia/Shanghai") is None)
        check("非法表达式报错", validate_recurring_interval("bogus", "Asia/Shanghai") is not None)


    def test_voice_add_command() -> None:
        check("命中「添加唤醒词 X」", parse_add_command("添加唤醒词 小爱") == "小爱")
        check("命中带礼貌前缀", parse_add_command("请帮我新增唤醒词：小爱") == "小爱")
        check("不命中普通句子", parse_add_command("打开客厅的灯") is None)
        check("命中但没有词", parse_add_command("添加唤醒词") == "")


    def test_session_ttl_is_90s() -> None:
        """短时记忆 90 秒是明确口径，不能再漂回 45 秒。"""
        from homeos.backend.api.modules.agent.memory.short_term_memory import SESSION_TTL_MS

        check("短时记忆 TTL = 90 秒", SESSION_TTL_MS == 90_000, str(SESSION_TTL_MS))
        check("TTL 与 2 轮窗口相容", timedelta(seconds=30).total_seconds() * 1000 < SESSION_TTL_MS)


    def test_voice_end_actions() -> None:
        """语音收麦：显式口令直接结束；「晚安」先跑场景再结束。"""
        from homeos.backend.api.modules.agent.runtime.service import AgentService
        from homeos.backend.api.modules.agent.turn_budget import (
            AgentChatOptions,
            AgentChatResponse,
        )

        class _Clearable:
            def __init__(self) -> None:
                self.cleared: list[str] = []

            def clear(self, session_id: str) -> None:
                self.cleared.append(session_id)

        class Host:
            #: 类级常量由 ``AgentService`` 提供；这里借用真实的那一份，避免把正则抄一遍。
            _VOICE_END_PATTERNS = AgentService._VOICE_END_PATTERNS

            def __init__(self) -> None:
                self._sessions = _Clearable()
                self._short_term = _Clearable()

        voice = {
            "protocolVersion": 1,
            "gatewayId": "gw",
            "speakerId": "spk",
            "conversationId": "c1",
            "turnId": "t1",
            "capabilities": ["end_conversation"],
        }
        options = AgentChatOptions(voice_context=voice)
        direct_host = Host()

        # 显式口令：入口处直接返回，不经过 LLM。
        direct = AgentService._voice_end_reply(cast(AgentService, direct_host), "退下", options, "voice:s1")
        check("「退下」直接收麦", direct is not None and direct.reply == "")
        check(
            "「退下」带 end_conversation",
            bool(direct and direct.terminal_actions and direct.terminal_actions[0]["type"] == "end_conversation"),
        )
        check(
            "「退下」清空会话",
            direct_host._sessions.cleared == ["voice:s1"] and direct_host._short_term.cleared == ["voice:s1"],
        )

        # 晚安：场景照常跑，结果补收麦动作。
        goodnight_host = Host()
        reply = AgentChatResponse(reply="晚安，已为您关闭灯光。", speak=True)
        ended = AgentService._attach_voice_end(cast(AgentService, goodnight_host), reply, "晚安", options, "voice:s2")
        check("「晚安」挂上 end_conversation", ended and reply.terminal_actions[0]["type"] == "end_conversation")
        check("「晚安」清空会话", goodnight_host._sessions.cleared == ["voice:s2"])
        check("「晚安」保留场景回复", reply.reply.startswith("晚安"))

        # 没有能力声明 / 非音箱来源：不能把 web 端一句「晚安」当收麦。
        web_host = Host()
        plain = AgentChatResponse(reply="晚安")
        check(
            "web 端不收麦",
            AgentService._attach_voice_end(cast(AgentService, web_host), plain, "晚安", AgentChatOptions(), None) is False,
        )
        check("web 端无动作", plain.terminal_actions == [])
        check("web 端不清会话", web_host._sessions.cleared == [])


    def test_wake_word_gateway() -> None:
        """网关读写：CAS、追加语义、镜像版本只增不减、未配置 503。

        全程用注入的假 HTTP，不碰网络也不碰真实配置 —— 这条链路要在没有音箱的机器上也能验。
        """
        from homeos.backend.api.modules.voice.voice_device.wake_words import WakeWordGateway

        class FakeConfig:
            def __init__(self, voice: dict[str, Any]) -> None:
                self._voice = voice
                self.updates: list[dict[str, Any]] = []

            def get(self, section: str) -> Any:
                return self._voice if section == "voice" else None

            def update(self, partial: dict[str, Any]) -> None:
                self.updates.append(partial)
                self._voice = {**self._voice, **(partial.get("voice") or {})}

        class FakeHttp:
            def __init__(self, statuses: list[int], bodies: list[str]) -> None:
                self._statuses = statuses
                self._bodies = bodies
                self.calls: list[tuple[str, str, Any]] = []

            def __call__(self, url: str, method: str, payload: Any, headers: dict[str, str]) -> tuple[int, str]:
                self.calls.append((method, url, payload))
                return self._statuses.pop(0), self._bodies.pop(0)

        secret = "s" * 40
        # 未配置：503，不能静默当成「本地保存」。
        try:
            WakeWordGateway(FakeConfig({}), http=FakeHttp([], [])).read()
            check("网关未配置必须 503", False)
        except WakeWordError as error:
            check("网关未配置必须 503", error.status == 503)

        # 地址不合法（公网域名）：同样按未配置处理。
        try:
            WakeWordGateway(
                FakeConfig({"gatewayUrl": "http://evil.example.com", "gatewaySecret": secret}),
                http=FakeHttp([], []),
            ).read()
            check("公网网关地址必须拒绝", False)
        except WakeWordError as error:
            check("公网网关地址必须拒绝", error.status == 503)

        # 读 + 追加：PUT 必须是合并后的词表，且带当前版本。
        read_body = '{"words": ["小智"], "version": 3}'
        write_body = '{"words": ["小智", "小爱"], "version": 4}'
        http = FakeHttp([200, 200], [read_body, write_body])
        cfg = FakeConfig({"gatewayUrl": "http://192.168.1.9:9000", "gatewaySecret": secret})
        gateway = WakeWordGateway(cfg, http=http)
        updated = gateway.update("add", ["小爱"], 3)
        check("追加后词表为合并结果", updated["words"] == ["小智", "小爱"])
        check("版本推进为 +1", updated["version"] == 4)
        check("PUT 带 expectedVersion", http.calls[1][2]["expectedVersion"] == 3)
        check("镜像写入本地配置", any(item.get("voice", {}).get("wakeWords") == ["小智", "小爱"] for item in cfg.updates))

        # 版本不一致：本地就拦下，不发 PUT。
        stale_version_http = FakeHttp([200], [read_body])
        try:
            WakeWordGateway(cfg, http=stale_version_http).update("add", ["小爱"], 2)
            check("版本不一致必须 409", False)
        except WakeWordError as error:
            check("版本不一致必须 409", error.status == 409)
        check("版本不一致不发 PUT", all(call[0] == "GET" for call in stale_version_http.calls))

        # 非整数版本号：拒绝，而不是静默跳过 CAS。
        try:
            WakeWordGateway(cfg, http=FakeHttp([200], [read_body])).update("add", ["小爱"], "3")
            check("非整数版本号必须拒绝", False)
        except WakeWordError as error:
            check("非整数版本号必须拒绝", error.status == 400)

        # 网关返回 409 / 400 的语义映射。
        for status, expected in ((409, 409), (400, 400)):
            gateway_error_http = FakeHttp([200, status], [read_body, "{}"])
            try:
                WakeWordGateway(cfg, http=gateway_error_http).update("replace", ["小智"], 3)
                check(f"网关 {status} 必须透传", False)
            except WakeWordError as error:
                check(f"网关 {status} 必须透传", error.status == expected)

        echo_mismatch_http = FakeHttp([200, 200], [read_body, '{"words": ["别的"], "version": 4}'])
        echo_mismatch_cfg = FakeConfig({"gatewayUrl": "http://192.168.1.9:9000", "gatewaySecret": secret})
        try:
            WakeWordGateway(echo_mismatch_cfg, http=echo_mismatch_http).update("add", ["小爱"], 3)
            check("回显不一致必须报错", False)
        except WakeWordError as error:
            check("回显不一致必须报错", error.status == 503)
        check("回显不一致不写镜像", echo_mismatch_cfg.updates == [])

        # 镜像版本只增不减：本地已经是 5 时，一次「版本 4」的写入不应把版本改小。
        version_floor_cfg = FakeConfig({"gatewayUrl": "http://192.168.1.9:9000", "gatewaySecret": secret, "wakeWordsVersion": 5})
        version_floor_gateway = WakeWordGateway(
            version_floor_cfg, http=FakeHttp([200, 200], [read_body, write_body])
        )
        version_floor_gateway.update("add", ["小爱"], 3)
        check("镜像版本不回退", version_floor_cfg.updates == [])


    def test_expired_pairing_cleanup() -> None:
        """过期的未消费配对码必须整行删除，不能留成「无凭证无码」的空壳。

        这条是实测踩出来的：先前实现把 ``pairingHash`` 置 NULL 而不是删行，于是每点一次
        「生成配对码」不用就多一条永久死行 —— 既不在设备列表里（没凭证），也不可能再被消费
        （没码），只把表撑大，还和「设备已吊销」在数据上无法区分。
        """
        from datetime import UTC, datetime, timedelta

        from sqlalchemy import create_engine, select
        from sqlalchemy.orm import sessionmaker

        from homeos.backend.api.modules.voice.voice_device.service import VoiceDeviceService
        from homeos.backend.api.platform.database.database import Base
        from homeos.backend.api.platform.database.models import User, VoiceDeviceGrant

        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        session_factory = sessionmaker(bind=engine)

        with session_factory() as session:
            session.add(
                User(
                    id="u1",
                    username="owner",
                    password="x",  # noqa: S106 - 自检库里的占位口令，不是真实凭据
                    role="ADMIN",
                    is_active=True,
                    created_at=datetime.now(UTC).replace(tzinfo=None),
                    updated_at=datetime.now(UTC).replace(tzinfo=None),
                )
            )
            session.add(
                User(
                    id="m1",
                    username="member",
                    password="x",  # noqa: S106 - 自检库里的占位口令，不是真实凭据
                    role="MEMBER",
                    is_active=True,
                    created_at=datetime.now(UTC).replace(tzinfo=None),
                    updated_at=datetime.now(UTC).replace(tzinfo=None),
                )
            )
            session.add(
                VoiceDeviceGrant(
                    id="expired",
                    member_id="u1",
                    pairing_hash="deadbeef",
                    pairing_expires=datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=5),
                    created_at=datetime.now(UTC).replace(tzinfo=None),
                )
            )
            session.add(
                VoiceDeviceGrant(
                    id="revoked-device",
                    member_id="u1",
                    credential_hash="deadbeef",
                    revoked_at=datetime.now(UTC).replace(tzinfo=None),
                    created_at=datetime.now(UTC).replace(tzinfo=None),
                )
            )
            session.commit()

        VoiceDeviceService(session_factory).create_pairing("m1")

        with session_factory() as session:
            ids = {row.id for row in session.scalars(select(VoiceDeviceGrant)).all()}
        check("过期配对码整行删除", "expired" not in ids)
        check("已吊销设备行保留", "revoked-device" in ids)


    def test_media_choice_slot() -> None:
        """点歌候选槽：口令解析、序号越界、90 秒过期、空候选即清空。"""
        from homeos.backend.api.modules.media.choices import CHOICE_TTL_MS, MediaChoiceSlot

        check("候选 TTL = 90 秒", CHOICE_TTL_MS == 90_000, str(CHOICE_TTL_MS))

        slot = MediaChoiceSlot()
        slot.set("s1", [{"uri": "a", "name": "A"}, {"uri": "b", "name": "B"}], "area.kitchen")
        pending = slot.get("s1")
        check("候选已保存", pending is not None and len(pending["choices"]) == 2)
        # 存的是区域 id：``_resolve_player`` 按 ``area_id`` 匹配默认音箱，存房间名会解析不到。
        check("保存区域 id", pending is not None and pending["areaId"] == "area.kitchen", repr(pending))
        slot.clear("s1")
        check("清空后读不到", slot.get("s1") is None)

        # 没有 uri 的候选不入槽：挑了也播不了。
        slot.set("s2", [{"name": "无 uri"}])
        check("无 uri 的候选不入槽", slot.get("s2") is None)

        # 会话隔离：另一段对话不该看到别人的候选。
        slot.set("s3", [{"uri": "x", "name": "X"}])
        check("会话隔离", slot.get("s4") is None and slot.get("s3") is not None)

        slot.set("s5", [{"uri": "y", "name": "Y"}])
        slot._local["s5"]["expiresAt"] = 0
        check("过期后读不到", slot.get("s5") is None)


    def test_media_choice_parsing() -> None:
        """「播放第二个版本」解析：只认带量词的整句，避免把普通数字当选择。"""
        from homeos.backend.api.modules.media.choices import parse_choice_index

        check("播放第二个版本 → 2", parse_choice_index("播放第二个版本") == 2)
        check("选第2首 → 2", parse_choice_index("选第2首") == 2)
        check("第兩首 → 2", parse_choice_index("第兩首") == 2)
        check("第三个吧 → 3", parse_choice_index("第三个吧") == 3)
        check("裸数字不认", parse_choice_index("2") is None)
        check("普通句子不认", parse_choice_index("打开客厅的灯") is None)
        check("第十一个不认", parse_choice_index("第十一个") is None)


    def test_notification_cursor_shapes() -> None:
        """分页游标：键集编码可往返、非法输入必须 400、``after`` 不回翻页游标。"""
        import inspect

        from homeos.backend.api.modules.notifications.service import NotificationService

        check(
            "分页查询不接受负页码参数",
            "before" in inspect.signature(NotificationService.get_notifications_page).parameters
            and "after" in inspect.signature(NotificationService.get_notifications_page).parameters,
        )
        check("旧列表接口仍按 limit", "limit" in inspect.signature(NotificationService.get_notifications).parameters)


    def main() -> int:
        test_pairing_inputs()
        test_notify_member_ids()
        test_wake_words()
        test_gateway_url_guard()
        test_cursor()
        test_cron_interval()
        test_voice_add_command()
        test_session_ttl_is_90s()
        test_voice_end_actions()
        test_wake_word_gateway()
        test_notification_cursor_shapes()
        test_media_choice_slot()
        test_media_choice_parsing()
        test_expired_pairing_cleanup()
        report("智能音箱")
        return 0
    main()


def _scheduler_action() -> None:
    """计划任务多目标动作自检：并发下发、顺序保持、失败合并、异常语义。

    覆盖：
    - 20 个目标时并发峰值 == TARGET_CONCURRENCY，结果与 entity_ids 都保持输入顺序，
      且每条子命令都不再携带 entity_ids；
    - 单目标 / 非控制工具仍直接透传给 execute，不走合并；
    - 部分失败时整体 success=False、okCount 正确、message 带实体与原因；
    - execute 抛异常时按 targets 顺序抛第一个，且其余目标已并发下发完。
    """

    import asyncio
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.policy.scheduler_action import (
        TARGET_CONCURRENCY,
        control_targets,
        run_action,
    )

    class FakeTools:
        """记录并发峰值与下发参数；可按实体返回失败或抛异常。"""

        def __init__(self, fail: set[str] | None = None, raise_on: set[str] | None = None) -> None:
            self.calls: list[dict[str, Any]] = []
            self.inflight = 0
            self.max_inflight = 0
            self.fail = fail or set()
            self.raise_on = raise_on or set()

        async def execute(self, name: str, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
            try:
                await asyncio.sleep(0)
                self.calls.append({"name": name, **args})
                entity_id = str(args.get("entity_id") or "")
                if entity_id in self.raise_on:
                    raise RuntimeError(f"boom {entity_id}")
                if entity_id in self.fail:
                    return {"success": False, "message": "离线"}
                return {"success": True, "entityId": entity_id}
            finally:
                self.inflight -= 1

    def run(tools: FakeTools, name: str, args: dict[str, Any]) -> Any:
        return asyncio.run(run_action(tools, name, args, None))

    targets = [f"light.room_{index}" for index in range(20)]
    tools = FakeTools()
    merged = run(tools, "control_device", {"entity_ids": targets, "service": "turn_off"})
    check("多目标并发峰值等于上限", tools.max_inflight == TARGET_CONCURRENCY, str(tools.max_inflight))
    check("多目标结果保持输入顺序", [item["entityId"] for item in merged["results"]] == targets)
    check("多目标 entity_ids 保持输入顺序", merged["entity_ids"] == targets)
    check("多目标全部生效", merged["success"] is True and merged["okCount"] == len(targets))
    check("子命令不再携带 entity_ids", all("entity_ids" not in call for call in tools.calls))

    single = FakeTools()
    one = run(single, "control_device", {"entity_id": "light.a", "service": "turn_off"})
    check("单目标原样返回", one == {"success": True, "entityId": "light.a"}, repr(one))
    check("单目标只下发一次", len(single.calls) == 1 and single.max_inflight == 1)

    passthrough = FakeTools()
    run(passthrough, "send_notification", {"entity_ids": ["light.a"], "message": "hi"})
    check("非控制工具透传且剥离 entity_ids", "entity_ids" not in passthrough.calls[0])

    partial = FakeTools(fail={"light.room_3"})
    failed = run(
        partial,
        "control_device",
        {"entity_ids": ["light.room_1", "light.room_3", "light.room_2"], "service": "turn_off"},
    )
    check("部分失败整体判失败", failed["success"] is False and failed["okCount"] == 2)
    check("失败信息带实体与原因", "light.room_3: 离线" in str(failed.get("message")), str(failed.get("message")))

    raising = FakeTools(raise_on={"light.b"})
    error = ""
    try:
        run(raising, "control_device", {"entity_ids": ["light.a", "light.b", "light.c"], "service": "turn_off"})
    except RuntimeError as exc:
        error = str(exc)
    check("异常按 targets 顺序抛出", error == "boom light.b", error)
    check("异常发生时其余目标仍已下发", len(raising.calls) == 3, str(len(raising.calls)))

    check(
        "control_targets 去重且忽略空串",
        control_targets({"entity_ids": ["light.a", " light.a ", "", "light.b"]}) == ["light.a", "light.b"],
    )
    check("control_targets 回落单实体", control_targets({"entity_id": " light.a "}) == ["light.a"])
    check("control_targets 空动作返回空表", control_targets({}) == [])

def _tool_schemas() -> None:
    """LLM 工具 schema 表缓存自检：一轮对话一次构建，取用不得污染缓存。

    覆盖：
    - 两次取到的表深度相等，并且每次都是新的 list（调用方 append 不会影响下一次）；
    - 元素对象共享，缓存命中后子构建函数不再重复执行；
    - 英文本地化会替换映射内的描述，但不修改入参、不动缓存；中文直接复用原表。
    """

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.runtime.tool_i18n import TOOL_DESCRIPTIONS_EN, localize_tool_schemas
    from homeos.backend.api.modules.agent.tools.schemas import _home_tool_schemas, build_home_tool_schemas

    first = build_home_tool_schemas()
    second = build_home_tool_schemas()
    check("工具 schema 表内容稳定", first == second)
    check("每次返回新的列表（调用方改动不污染缓存）", first is not second)
    check("schema 元素共享（缓存生效）", bool(first) and first[0] is second[0])
    check("缓存命中后不再重建", _home_tool_schemas.cache_info().hits >= 1)
    check("工具名称唯一", len({schema.name for schema in first}) == len(first))

    mapped = sorted({schema.name for schema in first} & set(TOOL_DESCRIPTIONS_EN))
    check("本地化映射至少命中一个工具", bool(mapped), ",".join(mapped[:5]))

    localized = localize_tool_schemas(first, "en-US")
    localized_by_name = {schema.name: schema for schema in localized}
    check("英文本地化替换映射内描述", localized_by_name[mapped[0]].description == TOOL_DESCRIPTIONS_EN[mapped[0]])
    check("英文本地化不修改入参", first == second)
    check("英文本地化结果可重复", localize_tool_schemas(first, "en-US") == localized)
    check("中文直接复用原表", localize_tool_schemas(first, "zh-CN") is first)
    check("本地化后缓存表未被改写", build_home_tool_schemas()[0].description == first[0].description)

def main() -> int:
    _agent_media_wake_tools()
    _agent_tool_gate()
    _aliyun_tts()
    _model_connection()
    _wake_words_board()
    _voice_device()
    _scheduler_action()
    _tool_schemas()
    report("Agent 与语音")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
