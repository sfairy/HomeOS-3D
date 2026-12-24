#!/usr/bin/env python3
"""vacuum_map_data、vacuum_position 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：vacuum_map_data, vacuum_position。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _vacuum_map_data() -> None:
    """扫地机地图数据代理的自检（上游 `camera_map_data_response`）。

    只测**纯函数与注册表**：`_decode_map_data` 的编码分支、解压上限、路由登记与白名单；
    HTTP 链路（授权/连接/流式读取）由集成测试覆盖。
    """


    import gzip
    import zlib

    from fastapi import HTTPException

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.home_assistant.routers.proxy import (
        ALLOWED_MEDIA_PROXY_PREFIXES,
        CAMERA_MAP_DATA_MAX_BYTES,
        _decode_map_data,
        allowed_media_proxy_path,
        router,
    )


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

        report("扫地机地图数据")
    main()


def _vacuum_position() -> None:
    """石头扫地机位置共享读取：会话隔离、坐标校验与实体上限。"""

    import asyncio

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.home_assistant.ha.integration.client import HAClientError
    from homeos.backend.api.modules.home_assistant.ha.integration.vacuum_position import (
        MAX_COORDINATE,
        MAX_ENTITIES,
        RoborockPositionReads,
    )

    class _FakeClient:
        def __init__(self, payload: object, entity_id: str = 'vacuum.robot') -> None:
            self.base_url = 'http://ha.local'
            self.payload = payload
            self.entity_id = entity_id
            self.calls: list[tuple] = []

        async def call_service(self, domain: str, service: str, target: object, data: dict):
            self.calls.append((domain, service, target, data))
            return self.payload

    def test_shared_and_session_isolation() -> None:
        client = _FakeClient({'service_response': {'vacuum.robot': {'x': 10, 'y': 20}}})
        reads = RoborockPositionReads()
        session = ('source', 1, ('cleaning', '2026-01-01T00:00:00'))

        async def scenario():
            first = await reads.get(client, session, 'vacuum.robot')
            second = await reads.get(client, session, 'vacuum.robot')
            mismatched = await reads.get(client, ('source', 2, ('cleaning', None)), 'vacuum.robot')
            return first, second, mismatched

        first, second, mismatched = asyncio.run(scenario())
        check('首次读取返回坐标', first == {'x': 10, 'y': 20}, repr(first))
        check('间隔内共享同一读取任务', second == first and len(client.calls) == 1, f'calls={client.calls}')
        check('会话不匹配返回空', mismatched is None)
        check('服务调用参数正确', client.calls[0] == ('roborock', 'get_vacuum_current_position', 'vacuum.robot', {}), repr(client.calls))

    def test_coordinate_validation() -> None:
        for payload, label in (
            ({'service_response': {'vacuum.robot': {'x': float('nan'), 'y': 5}}}, 'NaN 坐标'),
            ({'service_response': {'vacuum.robot': {'x': MAX_COORDINATE + 1, 'y': 0}}}, '超出坐标上限'),
            ({'service_response': {'vacuum.robot': {'x': True, 'y': 1}}}, '布尔坐标'),
            ({'service_response': {}}, '缺少实体条目'),
        ):
            reads = RoborockPositionReads()
            try:
                asyncio.run(reads.get(_FakeClient(payload), ('source', 1, ('cleaning', None)), 'vacuum.robot'))
            except HAClientError:
                check(f'{label} 被拒绝', True)
            else:
                raise AssertionError(f'{label} 应抛出 HAClientError')

    def test_entity_cap() -> None:
        reads = RoborockPositionReads()

        async def scenario():
            for index in range(MAX_ENTITIES + 2):
                client = _FakeClient({'service_response': {'vacuum.robot': {'x': 1, 'y': 2}}})
                client.base_url = f'http://ha{index}.local'
                await reads.get(client, ('source', 1, ('cleaning', None)), 'vacuum.robot')

        asyncio.run(scenario())
        check('位置任务表有上限', len(reads._reads) <= MAX_ENTITIES, f'reads={len(reads._reads)}')

    def main() -> int:
        test_shared_and_session_isolation()
        test_coordinate_validation()
        test_entity_cap()
        report('扫地机位置共享读取')
        return 0

    main()


def main() -> int:
    _vacuum_map_data()
    _vacuum_position()
    report("扫地机")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
