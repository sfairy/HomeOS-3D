#!/usr/bin/env python3
"""唤醒词网关：整表 CAS 与按设备（板端）写入自检。

覆盖：
- ``expectedGatewayId`` 与当前网关不一致时 409（防写到另一台网关）；
- 板端词表：设备 ID 形状、1-5 个词、每个 2-8 汉字、``rebootDelayMs`` 透传、状态码分档；
- ``_parse`` 对 ``devices`` 严格校验（字段类型错位时整份 503，而不是静默丢设备）。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.voice_device.wake_words import WakeWordError, WakeWordGateway

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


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
    print(f"唤醒词网关自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
