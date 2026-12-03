#!/usr/bin/env python3
"""扫地机地图数据代理的自检（上游 0.9.4 `camera_map_data_response`）。

只测**纯函数与注册表**：`_decode_map_data` 的编码分支、解压上限、路由登记与白名单；
HTTP 链路（授权/连接/流式读取）由集成测试覆盖。
"""

from __future__ import annotations

import gzip
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi import HTTPException

from homeos.backend.src.api.ha.proxy import (
    ALLOWED_MEDIA_PROXY_PREFIXES,
    CAMERA_MAP_DATA_MAX_BYTES,
    _decode_map_data,
    allowed_media_proxy_path,
    router,
)

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def main() -> None:
    payload = b'{"paths": [[[0, 0], [1, 1]]], "dimensions": {"width": 100, "height": 100}}'

    raw = gzip.compress(payload, mtime=0)
    check("gzip 解压", _decode_map_data(raw, "gzip") == payload)

    deflated = zlib.compress(payload)
    check("deflate 解压", _decode_map_data(deflated, "deflate") == payload)

    check("无编码透传", _decode_map_data(payload, "") == payload)

    # 多段 Content-Encoding 取最后一段（`gzip, gzip` 这类叠加编码）。
    check("多段编码取末段", _decode_map_data(raw, "identity, gzip") == payload)

    # 解压后超过上限要 413，而不是把进程内存吃掉。
    bomb = zlib.compress(b"\0" * (CAMERA_MAP_DATA_MAX_BYTES + 1024))
    try:
        _decode_map_data(bomb, "deflate")
    except HTTPException as error:
        check("解压超限拒绝", error.status_code == 413)
    else:
        raise AssertionError("解压超限拒绝 失败：未抛 413")

    # 未压缩但超限也要拒绝。
    try:
        _decode_map_data(b"\0" * (CAMERA_MAP_DATA_MAX_BYTES + 1), "")
    except HTTPException as error:
        check("明文超限拒绝", error.status_code == 413)
    else:
        raise AssertionError("明文超限拒绝 失败：未抛 413")

    # 路由必须登记，否则前端永远 404。
    paths = {getattr(route, "path", "") for route in router.routes}
    check("路由已登记", "/api/camera_map_data_proxy/{path:path}" in paths)

    # 前缀必须在白名单里，否则 `_guard_media_request` 会先拒掉。
    prefix = "/api/camera_map_data_proxy/"
    check("前缀在白名单", prefix in ALLOWED_MEDIA_PROXY_PREFIXES)
    check("白名单放行实体路径", allowed_media_proxy_path(prefix + "camera.robot"))
    check("白名单拒绝穿越", not allowed_media_proxy_path(prefix + "../secrets"))

    print(f"扫地机地图数据自检通过：{len(CHECKS)} 项")


if __name__ == "__main__":
    main()
