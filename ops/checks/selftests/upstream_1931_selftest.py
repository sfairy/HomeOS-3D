#!/usr/bin/env python3
"""上游 1.9.31 增量业务自检。

覆盖：成员别名规范化、AIGC 地区限制头、HA 广播配置存储/LAN 解析、MP3 时长估算、
语音网关 announce 队列容量/优先级抢占/单次下发 5 条/回执结算。
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report


def _aliases() -> None:
    from homeos.backend.api.modules.auth.user_aliases import (
        UserAliasValidationError,
        normalize_user_aliases_input,
        parse_user_aliases,
    )

    check("别名解析空值", parse_user_aliases(None) == [])
    check("别名解析 JSON", parse_user_aliases('["爸爸","老爸"]') == ["爸爸", "老爸"])
    check("别名解析坏 JSON", parse_user_aliases("not-json") == [])
    check("别名空输入存 NULL", normalize_user_aliases_input([]) is None)
    check("别名去重去空白", normalize_user_aliases_input([" 爸爸 ", "爸爸", ""]) == '["爸爸"]')
    for bad, message in (
        ("not-array", "Invalid aliases"),
        (["a"] * 11, "At most 10 aliases allowed"),
        ([1], "Invalid alias"),
        (["x" * 21], "Alias must be 1-20 characters"),
    ):
        try:
            normalize_user_aliases_input(bad)
            check(f"别名非法输入拒绝：{bad!r}", False)
        except UserAliasValidationError as error:
            check(f"别名错误文案：{message}", str(error) == message, str(error))


def _member_management() -> None:
    """成员档案的实际链路：别名点名、音箱归属解析、推送收件人归并与删除清理。"""
    import json
    from datetime import UTC, datetime

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import sessionmaker

    from homeos.backend.api.modules.agent.runtime.env_context import HomeEnvironmentContextService
    from homeos.backend.api.modules.auth.routers.auth_account import (
        _cancel_member_self_tasks,
        _remove_member_from_notify_lists,
    )
    from homeos.backend.api.modules.notifications.recipients import normalize_household_recipients_sync
    from homeos.backend.api.modules.voice.voice_device.service import VoiceDeviceService
    from homeos.backend.api.platform.database.database import Base
    from homeos.backend.api.platform.database.models import (
        AgentScheduledTask,
        User,
        VoiceDeviceGrant,
    )

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    now = datetime.now(UTC).replace(tzinfo=None)
    with session_factory() as session:
        session.add_all(
            [
                User(
                    id="admin",
                    username="owner",
                    password="x",  # noqa: S106 - 自检占位
                    display_name="户主",
                    role="ADMIN",
                    is_active=True,
                    created_at=now,
                    updated_at=now,
                ),
                User(
                    id="mom",
                    username="mom",
                    password="x",  # noqa: S106 - 自检占位
                    display_name="张丽",
                    aliases=json.dumps(["妈妈", "老妈"], ensure_ascii=False),
                    role="MEMBER",
                    is_active=True,
                    created_at=now,
                    updated_at=now,
                ),
                VoiceDeviceGrant(
                    id="grant-mom",
                    member_id="mom",
                    voice_gateway_id="gw",
                    voice_device_id="spk-mom",
                    credential_hash="c1",
                    allow_receive_intercom=True,
                    notify_member_ids=json.dumps(["admin", "mom"], ensure_ascii=False),
                    created_at=now,
                ),
                AgentScheduledTask(
                    id="once-self",
                    name="提醒",
                    enabled=True,
                    schedule_type="ONCE",
                    actor=json.dumps({"userId": "mom"}),
                    meta=json.dumps({"notifyScope": "SELF"}),
                ),
                AgentScheduledTask(
                    id="recurring-self",
                    name="周期提醒",
                    enabled=True,
                    schedule_type="RECURRING",
                    actor=json.dumps({"userId": "mom"}),
                    meta=json.dumps({"notifyScope": "SELF"}),
                ),
                AgentScheduledTask(
                    id="recurring-all",
                    name="全屋广播",
                    enabled=True,
                    schedule_type="RECURRING",
                    actor=json.dumps({"userId": "mom"}),
                    meta=json.dumps({"notifyScope": "ALL"}),
                ),
            ]
        )
        session.commit()

    service = VoiceDeviceService(session_factory)
    matched, error = service.find_member_by_name("老妈")
    check("按称呼别名匹配通知收件人", error is None and matched == {"id": "mom", "name": "张丽"}, repr((matched, error)))
    resolved = service.resolve_announce_targets({"targetScope": "member", "targetMember": "妈妈"})
    check(
        "按称呼别名解析传话音箱",
        resolved.get("status") == "ok"
        and [t.get("memberId") for t in resolved.get("targets") or []] == ["mom"],
        repr(resolved),
    )
    names_line = HomeEnvironmentContextService(session_factory=session_factory)._member_names_sync()
    check("提示词称呼包含别名", "张丽（别名：妈妈、老妈）" in names_line, names_line)
    check("成员通知收件人归并到管理员", normalize_household_recipients_sync(session_factory, ["mom"]) == ["admin"])
    check(
        "管理员与成员混合收件人去重归并",
        normalize_household_recipients_sync(session_factory, ["admin", "mom"]) == ["admin"],
    )
    check("无管理员时保持原收件人", normalize_household_recipients_sync(None, ["mom"]) == ["mom"])

    with session_factory() as session:
        _cancel_member_self_tasks(session, "mom")
        _remove_member_from_notify_lists(session, "mom")
        session.commit()
        tasks = {row.id: bool(row.enabled) for row in session.scalars(select(AgentScheduledTask)).all()}
        grant = session.get(VoiceDeviceGrant, "grant-mom")
        assert grant is not None
        notify = grant.notify_member_ids
    check("删除成员停用一次性与周期本人任务", not tasks["once-self"] and not tasks["recurring-self"], repr(tasks))
    check("删除成员保留全屋任务", tasks["recurring-all"], repr(tasks))
    check("删除成员清理音箱默认推送名单", json.loads(notify or "[]") == ["admin"], repr(notify))


def _aigc() -> None:
    from homeos.backend.api.modules.agent.aigc_compliance import (
        AIGC_RESTRICTED_HEADER,
        AIGC_RESTRICTED_MESSAGE,
        assert_aigc_allowed,
    )
    from homeos.backend.api.platform.http.errors import BusinessException

    def request(values: list[str]) -> object:
        return SimpleNamespace(headers=SimpleNamespace(getlist=lambda name: values))

    check("未带限制头放行", assert_aigc_allowed(request([])) is None)  # type: ignore[arg-type]
    check("非 1 值放行", assert_aigc_allowed(request(["0"])) is None)  # type: ignore[arg-type]
    try:
        assert_aigc_allowed(request(["0", "1"]))  # type: ignore[arg-type]
        check("多值含 1 拒绝", False)
    except BusinessException as error:
        check("AIGC 错误文案", AIGC_RESTRICTED_MESSAGE in str(error.message), str(error))
    # 6 个入口函数均调用 assert_aigc_allowed
    import inspect

    from homeos.backend.api.modules.agent.routers import agent_chat

    for name in ("ping", "chat", "chat_stream", "test_model_connection", "preview_tts", "tts_audio"):
        func = getattr(agent_chat, name)
        source = inspect.getsource(func)
        check(f"AIGC 守卫挂载：{name}", "assert_aigc_allowed" in source)
    check("限制头常量一致", AIGC_RESTRICTED_HEADER == "x-aura-aigc-restricted")


def _mp3() -> None:
    from homeos.backend.api.modules.agent.speech.tts import estimate_mp3_duration_ms

    check("空音频回退", estimate_mp3_duration_ms(b"", 4) == 2500)
    # MPEG1 Layer3 128kbps 44100Hz 单帧长度 417 字节；构造 4 帧应 >500ms
    header = bytes([0xFF, 0xFB, 0x90, 0x00])
    frame = header + b"\x00" * (417 - 4)
    with_id3 = b"ID3" + bytes([3, 0, 0, 0, 0, 0, 0]) + b"\x00" * 4 + frame * 20
    duration = estimate_mp3_duration_ms(with_id3, 0)
    check("ID3 + 有效帧时长估算", 500 < duration < 700, str(duration))
    invalid = b"\x00" * 100
    check("无效帧回退", estimate_mp3_duration_ms(invalid, 2) == 2500)


def _ha_config() -> None:
    from homeos.backend.api.modules.voice.ha_broadcast.config_store import (
        BroadcastConfigError,
        BroadcastConfigStore,
        clamp_volume,
        normalize_config,
        normalize_origin,
        normalize_speaker,
    )

    check("音量下限夹紧", clamp_volume(0, 0.5) == 0.1)
    check("音量上限夹紧", clamp_volume(3, 0.5) == 1.0)
    check("音量步长四舍五入", clamp_volume(0.456, 0.5) == 0.46)
    check("音量非法回退", clamp_volume("bad", 0.25) == 0.25)
    check("origin 规范化", normalize_origin("HTTP://10.0.0.7:8125/") == "http://10.0.0.7:8125")
    for bad in ("ftp://10.0.0.1", "http://10.0.0.1/path", "not-a-url"):
        try:
            normalize_origin(bad)
            check(f"origin 拒绝 {bad}", False)
        except BroadcastConfigError:
            check(f"origin 拒绝 {bad}", True)
    check("非 media_player 过滤", normalize_speaker({"entityId": "light.x"}) is None)
    speaker = normalize_speaker({"entityId": "media_player.living", "dayVolume": 2, "enabled": True})
    check("音箱默认恢复开启", speaker is not None and speaker["restoreAfterPlay"] is True)
    check("音箱默认夜间音量", speaker is not None and speaker["nightVolume"] <= 1.0)
    cfg = normalize_config({"lanBaseUrl": "http://10.0.0.7:8125/", "speakers": [{"entityId": "media_player.a"}]})
    check("配置规范化", cfg["lanBaseUrl"] == "http://10.0.0.7:8125" and len(cfg["speakers"]) == 1)
    with tempfile.TemporaryDirectory() as tmp:
        store = BroadcastConfigStore(tmp)
        (Path(tmp) / "ha-broadcast-speakers.json").write_text("{bad json", encoding="utf-8")
        check("损坏配置容错返回空配置", store.read() == {"lanBaseUrl": None, "speakers": []})
        store.write({"lanBaseUrl": "http://10.0.0.8:8125", "speakers": []})
        check("配置落盘回读", store.read()["lanBaseUrl"] == "http://10.0.0.8:8125")


def _ha_lan() -> None:
    from homeos.backend.api.modules.voice.ha_broadcast.service import (
        HaMediaAnnounceService,
        is_music_assistant_entity,
        is_private_ipv4,
    )

    check("私网 IPv4", is_private_ipv4("192.168.1.5") and is_private_ipv4("10.0.0.2"))
    check("非私网 IPv4", not is_private_ipv4("8.8.8.8") and not is_private_ipv4("example.com"))
    check("MA 实体识别", is_music_assistant_entity({"attributes": {"app_id": "music_assistant"}}))
    with tempfile.TemporaryDirectory() as tmp:
        service = HaMediaAnnounceService(data_dir=tmp)
        with patch.dict(os.environ, {"AURA_LAN_URL": "http://10.0.0.9:8125", "LAN_BASE_URL": ""}, clear=False):
            resolved = service.resolve_lan_base_url()
            check("LAN 环境变量优先", resolved["url"] == "http://10.0.0.9:8125" and resolved["source"] == "env")
        service.update_settings({"lanBaseUrl": "https://10.0.0.10:8125"})
        resolved = service.resolve_lan_base_url()
        check("LAN 面板配置最高优先", resolved["url"] == "https://10.0.0.10:8125" and resolved["source"] == "configured")
        check("https 地址告警", resolved["needsAttention"] is True)


def _gateway_queue() -> None:
    from homeos.backend.api.modules.voice.voice_gateway.service import VoiceGatewayService

    service = VoiceGatewayService()
    service._snapshots["gw"] = {
        "seen": 10**15,
        "state": {
            "capabilities": ["announce@1"],
            "devices": [{"voiceDeviceId": "d1", "online": True}, {"voiceDeviceId": "d2", "online": False}],
        },
    }
    base = {"gatewayId": "gw", "targetDeviceIds": ["d1"], "text": "hello", "ttlMs": 30000}
    check("无效文本拒绝", service.enqueue_announce({**base, "text": "  "})["reason"] == "invalid")
    offline = service.enqueue_announce({**base, "targetDeviceIds": ["d2"]})
    check("离线设备预过滤", offline["reason"] == "all_devices_offline" and offline["prefilteredOffline"] == ["d2"])
    outcomes: list[dict] = []
    result = service.enqueue_announce(base, outcomes.append)
    check("入队成功", result.get("queued") is True)
    for _ in range(31):
        result = service.enqueue_announce(base)
        check("入队成功", result.get("queued") is True)
    full = service.enqueue_announce(base)
    check("队列满拒绝普通优先级", full["reason"] == "queue_full")
    critical = service.enqueue_announce({**base, "priority": "critical", "text": "urgent"}, outcomes.append)
    check("critical 抢占最旧 normal", critical.get("queued") is True and bool(outcomes))
    check("被淘汰条目结算 evicted", outcomes[0]["evicted"] is True and outcomes[0]["failed"] == ["d1"])
    batch = service.dequeue_announces("gw")
    check("单次最多下发 5 条", len(batch) == 5)
    check("critical 优先下发", batch[0]["text"] == "urgent" and batch[0]["kind"] == "announce")
    entry = service._announce_in_flight[batch[0]["id"]]
    check("earcon 默认 alert", entry["earcon"] == "alert")
    done: list[dict] = []
    entry["onComplete"] = done.append
    service.process_announce_receipts("gw", [{"id": batch[0]["id"], "stage": "final", "result": {"delivered": ["d1"]}}])
    check("final 回执结算", bool(done) and done[-1]["delivered"] == ["d1"])


def main() -> int:
    ensure_repo_on_path()
    for _name, fn in (
        ("成员别名", _aliases),
        ("成员管理实际链路", _member_management),
        ("AIGC 守卫", _aigc),
        ("MP3 时长估算", _mp3),
        ("HA 广播配置", _ha_config),
        ("HA LAN 解析与识别", _ha_lan),
        ("语音网关 announce 队列", _gateway_queue),
    ):
        fn()
    report("上游 1.9.31 增量自检")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
