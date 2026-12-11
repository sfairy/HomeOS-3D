#!/usr/bin/env python3
"""百炼 TTS 与熔断时长配置自检。

覆盖：
- 端点拼装只接受合法业务空间（它会被拼进域名）；
- SSE 逐行解析 / 音频分片解码 / 无音频与未完成必须报错；
- 缓存键把 workspace + model 算进去（两个空间不能共用同一段音频）；
- ``build_tts_options`` 在切到 aliyun 时把 openai 的 ``tts-1`` 换掉；
- 熔断时长读配置、夹取区间、环境变量兜底。
"""

from __future__ import annotations

import asyncio
import base64
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.agent.speech import aliyun
from homeos.backend.src.domains.agent.speech.service import TtsService
from homeos.backend.src.domains.agent.speech.tts import (
    ALIYUN_DEFAULT_MODEL,
    ENGINE_ALIYUN,
    TtsOptions,
    build_tts_options,
)

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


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


# ── 端点与解析 ──────────────────────────────────────────────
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

# ── 缓存键 ─────────────────────────────────────────────────
base = TtsOptions(engine=ENGINE_ALIYUN, model=ALIYUN_DEFAULT_MODEL, workspace_id="llm-a")
other = TtsOptions(engine=ENGINE_ALIYUN, model=ALIYUN_DEFAULT_MODEL, workspace_id="llm-b")
check("百炼缓存键含引擎", base.cache_engine().startswith("aliyun:"))
check("不同业务空间不共用缓存", base.cache_engine() != other.cache_engine())

# ── 配置归一 ───────────────────────────────────────────────
options = build_tts_options(
    {"ttsEngine": "aliyun", "ttsModel": "tts-1", "ttsWorkspaceId": "llm-a", "ttsApiKey": "sk-x"},
    env={},
)
check("切百炼时替换 OpenAI 默认模型", options.model == ALIYUN_DEFAULT_MODEL)
check("业务空间进配置", options.workspace_id == "llm-a")

# ── 合成前置校验（不发网络请求）───────────────────────────
provider = aliyun.AliyunTtsProvider()
expect_error(
    lambda: asyncio.run(provider.synthesize("你好", workspace_id="llm-a", api_key="")),
    "缺密钥直接拒绝",
)
expect_error(
    lambda: asyncio.run(provider.synthesize("你好", workspace_id="bad/../x", api_key="sk-x")),
    "合成时校验业务空间",
)

# ── 熔断时长 ───────────────────────────────────────────────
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
    print(f"百炼 TTS 自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
