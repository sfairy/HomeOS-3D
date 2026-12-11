#!/usr/bin/env python3
"""模型连接自检端点自检。

覆盖：
- base 只接受 http(s)、无凭据 / 查询串 / 片段；
- 内网 / 本机地址允许无密钥探测，公网地址缺密钥直接判 missingKey；
- 掩码密钥只有在 base 与已保存一致时才被替换（否则等于拿已存密钥探别人服务器）。
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.api import agent as agent_api

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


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
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent_config=FakeAgentConfig())))
    response = SimpleNamespace(headers={})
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

# 内网 + 无密钥必须**通过闸门**走到真实探测。这里不复用真实网络：
# 自检在门禁里与其他 4 个作业并行执行，一次真实出网请求既慢又不稳定（会 flaky），
# 而这条断言要证明的只是「没有被 missingKey 拦下」，用替身把探测结果固定住即可。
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


def main() -> int:
    print(f"模型连接自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
