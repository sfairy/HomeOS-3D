#!/usr/bin/env python3
"""text_compression、disk_quota、automation_draft_ownership、profile_avatar、state_divergence、font_glyph_coverage 的业务自检（合并模块）。

由 6 个原 *_selftest.py 合并而来：text_compression, disk_quota, automation_draft_ownership, profile_avatar, state_divergence, font_glyph_coverage。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。

另含 `_retention_log_maintenance()`：日志库附加维护的触发口径与 auto_vacuum 诊断
（retention B14 的回归，见该函数说明）。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _text_compression() -> None:
    """`TextGZipMiddleware` 的边界自检（上游 `text_compression.py`）。

    覆盖点：q=0 拒绝、Range 跳过、低于阈值、非文本类型、已校验前缀判定、
    `Vary` 去重、弱 ETag、流式分块、HEAD、条件请求 304、排除的媒体前缀。
    """


    import asyncio
    import gzip
    import zlib
    from typing import Any

    from starlette.datastructures import Headers, MutableHeaders
    from starlette.types import Message

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.http.text_compression import (
        TextGZipMiddleware,
        _accepts_gzip,
        _content_length,
        _vary_encoding,
        _weak_validator,
    )


    def _scope(path: str, *, method: str = "GET", accept: str | None = "gzip", extra: list[tuple[bytes, bytes]] | None = None) -> dict[str, Any]:
        headers: list[tuple[bytes, bytes]] = []
        if accept is not None:
            headers.append((b"accept-encoding", accept.encode()))
        headers.extend(extra or [])
        return {"type": "http", "method": method, "path": path, "headers": headers}


    def _app(
        body: bytes,
        *,
        content_type: str = "text/html; charset=utf-8",
        status: int = 200,
        content_length: bool = True,
        streaming: bool = False,
        extra_headers: list[tuple[bytes, bytes]] | None = None,
    ):
        async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
            headers = [(b"content-type", content_type.encode())]
            if content_length:
                headers.append((b"content-length", str(len(body)).encode()))
            headers.append((b"etag", b'"abc123"'))
            headers.extend(extra_headers or [])
            await send({"type": "http.response.start", "status": status, "headers": headers})
            if streaming:
                middle = len(body) // 2
                await send({"type": "http.response.body", "body": body[:middle], "more_body": True})
                await send({"type": "http.response.body", "body": body[middle:], "more_body": False})
            else:
                await send({"type": "http.response.body", "body": body})

        return app


    async def _run_with_app(scope: dict[str, Any], app: Any, *, excluded: tuple[str, ...] = ()) -> list[dict[str, Any]]:
        middleware = TextGZipMiddleware(app, excluded_prefixes=excluded)
        sent: list[dict[str, Any]] = []

        # 签名与 ASGI ``Send`` 一致（``Message`` 而非 ``dict``），否则它不是合法的 send；记录时转成普通 dict，下游断言仍按字典读取。
        async def send(message: Message) -> None:
            sent.append(dict(message))

        async def receive() -> dict[str, Any]:
            return {"type": "http.request", "body": b"", "more_body": False}

        await middleware(scope, receive, send)
        return sent


    def _headers(sent: list[dict[str, Any]]) -> dict[str, str]:
        start = next(item for item in sent if item["type"] == "http.response.start")
        return {key.decode().lower(): value.decode() for key, value in start["headers"]}


    def _body(sent: list[dict[str, Any]]) -> bytes:
        return b"".join(item.get("body", b"") for item in sent if item["type"] == "http.response.body")


    def main() -> None:
        big = ("const value = 1;\n" * 400).encode()

        # 正常路径：压缩、Vary、弱 ETag、content-length 重算。
        scope = _scope("/bridge-static/app.js")
        sent = asyncio.run(_run_with_app(scope, _app(big)))
        headers = _headers(sent)
        check("gzip 压缩生效", headers.get("content-encoding") == "gzip")
        check("解压后字节一致", gzip.decompress(_body(sent)) == big)
        check("补 Vary", "accept-encoding" in headers.get("vary", "").lower())
        check("ETag 降弱", headers.get("etag") == 'W/"abc123"')
        check("content-length 为压缩后长度", int(headers.get("content-length", "0")) == len(_body(sent)))

        # q=0 明确拒绝。
        check("q=0 不压缩", not _accepts_gzip(["gzip;q=0"]))
        sent = asyncio.run(_run_with_app(_scope("/bridge-static/app.js", accept="gzip;q=0"), _app(big)))
        check("q=0 透传", "content-encoding" not in _headers(sent))

        # 多种编码 + q 值。
        check("q=0.5 接受", _accepts_gzip(["deflate, gzip;q=0.5"]))
        check("无 gzip 不接受", not _accepts_gzip(["br, deflate"]))

        # Range 请求跳过。
        sent = asyncio.run(
            _run_with_app(_scope("/bridge-static/app.js", extra=[(b"range", b"bytes=0-10")]), _app(big))
        )
        check("Range 跳过压缩", "content-encoding" not in _headers(sent))

        # 低于阈值。
        small = b"<html>ok</html>"
        sent = asyncio.run(_run_with_app(_scope("/bridge-static/small.html"), _app(small)))
        check("低于阈值不压缩", "content-encoding" not in _headers(sent))

        # 非文本类型。
        sent = asyncio.run(
            _run_with_app(_scope("/bridge-static/model.glb"), _app(big, content_type="model/gltf-binary"))
        )
        check("二进制不压缩", "content-encoding" not in _headers(sent))

        # 未校验前缀且类型不可判（octet-stream）不压。
        sent = asyncio.run(
            _run_with_app(_scope("/api/v1/other/data"), _app(big, content_type="application/octet-stream"))
        )
        check("未校验前缀不压缩", "content-encoding" not in _headers(sent))

        # 已校验前缀 + 后缀补判（content-type 为二进制也能压）。
        sent = asyncio.run(
            _run_with_app(
                _scope("/bridge-static/chunk.js"),
                _app(big, content_type="application/octet-stream"),
            )
        )
        check("已校验前缀按后缀压缩", _headers(sent).get("content-encoding") == "gzip")

        # 排除的媒体前缀。
        sent = asyncio.run(
            _run_with_app(_scope("/api/camera_proxy_stream/camera.x"), _app(big), excluded=("/api/camera_proxy_stream/",))
        )
        check("媒体前缀不压缩", "content-encoding" not in _headers(sent))

        # 流式压缩（无 content-length）。
        sent = asyncio.run(
            _run_with_app(_scope("/bridge-static/stream.js"), _app(big, content_length=False, streaming=True))
        )
        check("流式 gzip 压缩", _headers(sent).get("content-encoding") == "gzip")
        check("流式解压一致", zlib.decompress(_body(sent), 16 + zlib.MAX_WBITS) == big)

        # HEAD 不发 body、不改编码。
        sent = asyncio.run(_run_with_app(_scope("/bridge-static/app.js", method="HEAD"), _app(big)))
        check("HEAD 不压缩", "content-encoding" not in _headers(sent))

        # 条件请求命中弱 ETag → 304，且内层继续推的 body 必须被丢弃。回归点：304 没有 Content-Length，若把 FileResponse 后续的 body 块转发出去，uvicorn 会抛 "Response content longer than Content-Length"（GET /sw.js）。
        sent = asyncio.run(
            _run_with_app(
                _scope("/bridge-static/app.js", extra=[(b"if-none-match", b'W/"abc123"')]),
                _app(big, streaming=True),
            )
        )
        start = next(item for item in sent if item["type"] == "http.response.start")
        check("条件命中 304", start["status"] == 304)
        bodies = [item for item in sent if item["type"] == "http.response.body"]
        check("304 不转发内层 body", all(not item.get("body") for item in bodies), repr(_body(sent)[:40]))
        check("304 以空 body 收尾", bool(bodies) and bodies[-1].get("more_body") is False)

        # Vary 去重。
        headers_obj = MutableHeaders(raw=[(b"vary", b"Accept-Encoding")])
        _vary_encoding(headers_obj)
        check("Vary 不重复", headers_obj.getlist("vary") == ["Accept-Encoding"])

        # 弱 ETag 幂等。
        headers_obj = MutableHeaders(raw=[(b"etag", b'W/"x"')])
        _weak_validator(headers_obj)
        check("弱 ETag 幂等", headers_obj["etag"] == 'W/"x"')

        # content-length 解析。
        check("content-length 非法为 None", _content_length(Headers(raw=[(b"content-length", b"x")])) is None)
        check("content-length 负数为 None", _content_length(Headers(raw=[(b"content-length", b"-1")])) is None)

        # no-transform 跳过。
        sent = asyncio.run(
            _run_with_app(_scope("/bridge-static/app.js"), _app(big, extra_headers=[(b"cache-control", b"no-transform")]))
        )
        check("no-transform 跳过", "content-encoding" not in _headers(sent))

        report("文本 gzip ")
    main()


def _disk_quota() -> None:
    """磁盘占用治理自检：装饰模型墓碑回收 + 用户图片库配额。

    这两个问题同源 —— **「单个文件有上限」被当成了「磁盘有上限」**：

    - 装饰模型：删除只改名（墓碑）不 unlink，墓碑既不进列表也不进配额，删得越多盘吃得越多；
    - 用户图片：只校验单张 ≤ 20 MiB，没有总量 / 总张数上限，家用设备 eMMC 被壁纸写满是
      迟早的事，而写满之后连 SQLite 都写不进去（比「传不上去」严重得多）。

    装饰模型部分的背景：``ModelLibrary.remove()`` 刻意**不** unlink，而是把 ``<id>.glb`` 改名成
    ``.deleted-<id>.glb``。理由是用户在绘制页删掉装饰时，内存草稿仍引用着它；
    直接删文件会让「保存时核对引用」只能报「不存在」，无法区分「从未存在」和「刚被删」。

    墓碑的代价是**无界增长**：它既不出现在列表里，也不进库配额（``total_bytes()``
    只统计存活记录），用户删得越多磁盘吃得越多，单模型最多 12 MiB。设备常年不重启，
    只靠启动自愈回收等于永不回收。所以：

    1. ``purge_retired()`` 按 **ctime** 判断年龄 —— 不能用 mtime，``os.replace`` 会保留
       上传时刻的 mtime，那会让「刚删掉的老模型」当场被回收，草稿窗口直接失效；
    2. 保留期内**不**回收（草稿窗口必须活着）；
    3. 周期回收挂在保留清理的 maintenance_hooks 上（进程不重启也能生效）；
    4. 配额按「存活 + 墓碑」一起算，超额时先回收再判，避免「删了没腾出空间」。
    """


    import tempfile
    import time
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.routers import assets as assets_module
    from homeos.backend.api.modules.studio.studio3d import models as model_module
    from homeos.backend.api.modules.studio.studio3d.models import TOMBSTONE_TTL_SECONDS, ModelLibrary

    ASSET = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'


    def _library() -> tuple[ModelLibrary, Path]:
        root = Path(tempfile.mkdtemp(prefix='homeos-model-selftest-'))
        library = ModelLibrary(root / 'models')
        library.ensure_dirs()
        return library, library.root


    def test_delete_creates_tombstone() -> None:
        library, _root = _library()
        library.store(ASSET, '椅子', b'x' * 128)
        check('上传后存活', library.exists(ASSET))
        check('上传后不是墓碑', not library.is_retired(ASSET))

        check('删除返回 True', library.remove(ASSET) is True)
        check('删除后不再存活', not library.exists(ASSET))
        check('删除后进入墓碑态', library.is_retired(ASSET))
        check('墓碑文件真的在盘上', library.tombstone_path(ASSET).exists())
        check('存活字节归零', library.total_bytes() == 0)
        check('墓碑字节被单独统计', library.retired_bytes() == 128)


    def test_retention_window() -> None:
        """保留期内绝不回收：这正是不用 unlink 换来的能力。"""
        library, _ = _library()
        library.store(ASSET, '椅子', b'y' * 64)
        library.remove(ASSET)
        check('保留期内回收 0 字节', library.purge_retired() == 0)
        check('保留期内墓碑仍在', library.is_retired(ASSET))
        check('保留期是 7 天', TOMBSTONE_TTL_SECONDS == 7 * 24 * 60 * 60)


    def test_purge_after_window() -> None:
        library, _ = _library()
        library.store(ASSET, '椅子', b'z' * 256)
        library.remove(ASSET)
        freed = library.purge_retired(max_age_seconds=0)
        check('过期后回收全部字节', freed == 256)
        check('回收后墓碑文件消失', not library.tombstone_path(ASSET).exists())
        check('回收后退化为「从未存在」', not library.is_retired(ASSET))
        check('重复回收不报错且为 0', library.purge_retired(max_age_seconds=0) == 0)


    def test_age_uses_ctime_not_mtime() -> None:
        """回归：墓碑年龄必须按 ctime 判断。

        ``os.replace`` 保留原文件 mtime，所以「一年前上传、刚刚删除」的墓碑 mtime 是
        一年前；按 mtime 判断会当场回收，用户还没保存的草稿就引用不到它了。
        """
        library, _ = _library()
        library.store(ASSET, '旧模型', b'q' * 32)
        # 把存活文件伪装成「一年前上传」
        old = time.time() - 365 * 24 * 60 * 60
        import os

        os.utime(library.model_path(ASSET), (old, old))
        library.remove(ASSET)
        tombstones = list(library.root.glob('.deleted-*.glb'))
        check('墓碑文件名遵循约定', len(tombstones) == 1)
        check('墓碑 mtime 是上传时刻（老）', abs(tombstones[0].stat().st_mtime - old) < 5)

        freed = library.purge_retired()
        check('刚删的老模型不被回收', freed == 0)
        check('刚删的老模型仍是墓碑', library.is_retired(ASSET))


    def test_quota_counts_tombstones() -> None:
        """配额把墓碑算进来，超额时先回收，用户删了就能继续上传。"""
        library, _ = _library()
        original_library, original_model = model_module.MAX_LIBRARY_BYTES, model_module.MAX_MODEL_BYTES
        try:
            model_module.MAX_MODEL_BYTES = 4 * 1024 * 1024
            # 库配额故意设得比「存活 + 墓碑」小：只算存活时会误判为「还有空间」。
            model_module.MAX_LIBRARY_BYTES = 300
            library.store(ASSET, '大件', b'x' * 200)
            library.remove(ASSET)
            check('墓碑占着盘', library.retired_bytes() == 200)

            # 200 墓碑 + 200 新模型 = 400 > 300：超出配额。但墓碑还在保留期内，回收不掉，所以必须拒绝 —— 而不是把盘塞到 400。
            rejected = False
            try:
                library.store('b' * 32, '新件', b'y' * 200)
            except Exception:  # 只关心是否拒绝
                rejected = True
            check('墓碑计入配额后超额被拒绝', rejected)

            # 回收后可继续上传
            library.purge_retired(max_age_seconds=0)
            check('回收后墓碑字节归零', library.retired_bytes() == 0)
            library.store('b' * 32, '新件', b'y' * 200)
            check('腾出空间后可以上传', library.exists('b' * 32))
        finally:
            model_module.MAX_LIBRARY_BYTES = original_library
            model_module.MAX_MODEL_BYTES = original_model


    def test_recover_purges() -> None:
        """启动自愈顺带回收过期墓碑，并把释放字节数报出来。"""
        library, _ = _library()
        library.store(ASSET, '椅子', b'r' * 48)
        library.remove(ASSET)
        stats = library.recover()
        check('recover 带 retired 计数', 'retired' in stats)
        check('保留期内 recover 不回收', stats['retired'] == 0)


    def test_retention_service_runs_hooks() -> None:
        """维护钩子必须挂到保留清理上，且单个钩子失败不拖垮整轮。"""
        import asyncio

        from homeos.backend.api.modules.backup.retention.service import DatabaseRetentionService

        calls: list[str] = []

        def ok_hook() -> int:
            calls.append('ok')
            return 128

        def bad_hook() -> int:
            calls.append('bad')
            raise OSError('disk on fire')

        def second_hook() -> int:
            calls.append('second')
            return 0

        service = DatabaseRetentionService(
            session_factory=lambda: None,
            app_config=type('Cfg', (), {'get': lambda self, *_a, **_k: None})(),
            maintenance_hooks=(ok_hook, bad_hook, second_hook),
        )

        async def run() -> None:
            await service._run_full_cleanup()

        # run_cleanup 需要真库；这里只验证钩子的隔离与顺序，故替换掉 DB 段。
        service.run_cleanup = lambda: {'total': 0, 'deleted': {}, 'elapsedMs': 0}  # type: ignore[method-assign]
        service._persist_cleanup_stats = lambda _result: None  # type: ignore[method-assign]
        asyncio.run(run())
        check('钩子按顺序全部执行', calls == ['ok', 'bad', 'second'])
        check('失败钩子不影响后续', 'second' in calls)


    def test_user_asset_usage() -> None:
        """图片库占用统计：按 `root/<asset_id>/<file>` 结构逐文件累加。"""
        root = Path(tempfile.mkdtemp(prefix='homeos-assets-selftest-'))
        check('空库占用为 0', assets_module.user_asset_usage(root) == (0, 0))

        (root / ('a' * 32)).mkdir()
        (root / ('a' * 32) / 'wall.png').write_bytes(b'x' * 100)
        (root / ('b' * 32)).mkdir()
        (root / ('b' * 32) / 'poster.jpg').write_bytes(b'y' * 250)
        check('累加多目录多文件', assets_module.user_asset_usage(root) == (350, 2))

        # 目录里的非文件项（子目录 / 符号链接）不算素材文件
        (root / ('c' * 32)).mkdir()
        (root / ('c' * 32) / 'nested').mkdir()
        check('子目录不计入', assets_module.user_asset_usage(root) == (350, 2))

        # 根目录下直接放的散文件（历史遗留）不该被误算成素材
        (root / 'stray.txt').write_bytes(b'z' * 10)
        check('根目录散文件不计入', assets_module.user_asset_usage(root) == (350, 2))


    def test_user_asset_quota_constants() -> None:
        """配额必须存在且是「能装下几百张 4K 壁纸」的量级，别写成 100 MiB 卡死正常使用。"""
        total = assets_module.MAX_USER_ASSET_TOTAL_BYTES
        count = assets_module.MAX_USER_ASSET_COUNT
        typical = 2 * 1024 * 1024  # 手机直出照片约 2~4 MiB
        check('总量上限存在', total >= 1024 * 1024 * 1024)
        # 按「典型照片」而不是「满额单文件」算：20 MiB 是给 4K 壁纸留的余量，拿它乘张数会得出 10 GiB 这种没人会真去传的需求。
        check('总量上限能装 200 张典型照片', 200 * typical <= total)
        check('张数上限存在', count >= 500)
        check('张数上限不会先于总量撞上', count * typical >= total)


    def main() -> int:
        test_delete_creates_tombstone()
        test_retention_window()
        test_purge_after_window()
        test_age_uses_ctime_not_mtime()
        test_quota_counts_tombstones()
        test_recover_purges()
        test_retention_service_runs_hooks()
        test_user_asset_usage()
        test_user_asset_quota_constants()
        report('磁盘占用治理')
        return 0
    main()


def _automation_draft_ownership() -> None:
    """自动化草案归属校验自检（内存 SQLite）。

    草案是「待确认的家规」：确认后会把设备动作写进计划任务。没有归属校验时，任何已登录
    账号只要拿到 draft id（或枚举 ``GET /automation/drafts?sessionKey=…``，其中 sessionKey
    由调用方自己给）就能**读取、改写、导出到 HA、拆分**别人创建的规则。

    上一轮只补了 get / list / discard / prepare_apply，遗漏了 revise / set_targets /
    export / split —— 这里把四条路径一起钉住，避免「不能读、但能改」这种半开口子。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    import json
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from homeos.backend.api.modules.automation.drafts import AutomationDraftService
    from homeos.backend.api.modules.automation.schema import AutomationDraft, AutomationDraftRevision
    from homeos.backend.api.platform.database.database import Base

    OWNER = "user-owner"
    OTHER = "user-other"

    _SPEC = {
        "targets": [{"entityId": "light.kitchen", "name": "厨房灯"}],
        "action": {"service": "light.turn_on"},
        "triggers": [{"type": "time", "at": "22:30"}],
        "intentSummary": "每天 22:30 开厨房灯",
    }


    def make_service() -> tuple[AutomationDraftService, Session]:
        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        session = Session(engine)
        # service 自己开 session；这里只用一个长期 session 造数据。
        return AutomationDraftService(lambda: Session(engine)), session


    def seed(session: Session, *, principal: str | None, draft_id: str = "draft-1") -> str:
        session.add(
            AutomationDraft(
                id=draft_id,
                status="READY",
                raw_prompt="每天22:30开厨房灯",
                origin_session_key="sess-1",
                origin_principal_id=principal,
                identity_strength="STRONG" if principal else "NONE",
                expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1),
            )
        )
        session.add(
            AutomationDraftRevision(
                draft_id=draft_id,
                rev_seq=1,
                spec_json=json.dumps(_SPEC, ensure_ascii=False),
                spec_hash="x" * 64,
                preview_json=json.dumps({"intentSummary": _SPEC["intentSummary"]}, ensure_ascii=False),
            )
        )
        session.commit()
        return draft_id


    def test_read_paths_reject_other_principal() -> None:
        service, session = make_service()
        seed(session, principal=OWNER)

        check("get：别人读不到", service.get_draft("draft-1", OTHER) is None)
        check("get：本人能读到", service.get_draft("draft-1", OWNER) is not None)
        check("list：别人看不到", service.list_drafts(None, 50, OTHER) == [])
        check("list：本人能看到", len(service.list_drafts(None, 50, OWNER)) == 1)


    def test_mutation_paths_reject_other_principal() -> None:
        """revise / set_targets 必须同样拒绝：只堵读路径等于「不能读、但能改」。"""
        service, session = make_service()
        seed(session, principal=OWNER)

        other = service.revise_draft("draft-1", {"intentSummary": "被改掉了"}, principal_id=OTHER)
        check("revise：别人改不了", other.get("success") is False, str(other))

        targets = service.set_targets("draft-1", ["light.study"], principal_id=OTHER)
        check("set_targets：别人改不了目标", targets.get("success") is False, str(targets))

        # 本人能改，且确实落库（证明拒绝的是归属而不是「功能坏了」）。
        mine = service.revise_draft("draft-1", {"intentSummary": "本人改的"}, principal_id=OWNER)
        check("revise：本人可以改", mine.get("success") is True, str(mine))


    def test_discard_rejects_other_principal() -> None:
        service, session = make_service()
        seed(session, principal=OWNER)
        result = service.discard("draft-1", OTHER)
        check("discard：别人删不掉", result.get("success") is False, str(result))
        check("discard 后草案仍在", service.get_draft("draft-1", OWNER) is not None)


    def test_export_and_split_reject_other_principal() -> None:
        service, session = make_service()
        seed(session, principal=OWNER)

        exported = service.prepare_ha_export("draft-1", OTHER)
        check("export-ha：别人导不出", exported.get("ok") is False, str(exported))
        check("export-ha：原因为 not_found", exported.get("reason") == "not_found", str(exported))

        split = service.split_draft("draft-1", OTHER)
        check("split：别人拆不了", split.get("ok") is False, str(split))

        check("export-ha：本人可以导出", service.prepare_ha_export("draft-1", OWNER).get("ok") is True)


    def test_apply_rejects_other_principal() -> None:
        service, session = make_service()
        seed(session, principal=OWNER)
        prepared = service.prepare_apply("draft-1", OTHER)
        check("apply：别人落不了地", prepared.get("ok") is False, str(prepared))
        check("apply：原因为 not_found（不泄露草案存在）", prepared.get("reason") == "not_found", str(prepared))


    def test_legacy_draft_without_owner_stays_accessible() -> None:
        """历史草案（``origin_principal_id`` 为空）不能被新校验锁死。

        升级前创建的草案没有归属字段；如果一律拒绝，老用户的待确认草案会在升级后
        全部消失且无法清理。
        """
        service, session = make_service()
        seed(session, principal=None)
        check("无主草案仍可读", service.get_draft("draft-1", OTHER) is not None)
        check("无主草案仍出现在列表", len(service.list_drafts(None, 50, OTHER)) == 1)


    def test_internal_calls_without_principal_unrestricted() -> None:
        """内部调用（不传 principal）不受限：后台扫描、清理、Agent 未绑定身份等路径。"""
        service, session = make_service()
        seed(session, principal=OWNER)
        check("不传 principal 时不限制", service.get_draft("draft-1") is not None)


    def main() -> int:
        test_read_paths_reject_other_principal()
        test_mutation_paths_reject_other_principal()
        test_discard_rejects_other_principal()
        test_export_and_split_reject_other_principal()
        test_apply_rejects_other_principal()
        test_legacy_draft_without_owner_stays_accessible()
        test_internal_calls_without_principal_unrestricted()
        report("自动化草案归属")
        return 0
    main()


def _profile_avatar() -> None:
    """头像校验自检（对齐参考实现 ``isAvatarImage``）。

    用一段「结构合法的最小 JPEG」验证：前缀 / 体积 / base64 回环 / SOI-EOI / SOF0 尺寸；
    以及各类畸形输入必须被拒（这类字符串会被原样写库并下发给所有客户端）。
    """


    import base64

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.auth.avatar_image import (
        AVATAR_PREFIX,
        MAX_ENCODED_LENGTH,
        is_avatar_image,
    )


    def jpeg(side: int = 256, *, precision: int = 8, with_eoi: bool = True) -> bytes:
        """构造 SOI + SOF0 + EOI 的最小 JPEG 结构（不含真实熵编码数据）。"""
        sof = (
            b"\xff\xc0"
            + (17).to_bytes(2, "big")  # 段长
            + bytes([precision])
            + side.to_bytes(2, "big")  # 高
            + side.to_bytes(2, "big")  # 宽
            + bytes([3])  # 分量数
            + bytes([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
        )
        return b"\xff\xd8" + sof + (b"\xff\xd9" if with_eoi else b"")


    def data_uri(payload: bytes) -> str:
        return AVATAR_PREFIX + base64.b64encode(payload).decode("ascii")


    valid = data_uri(jpeg())
    check("接受 256×256 JPEG", is_avatar_image(valid))
    check("拒绝非字符串", not is_avatar_image(None))
    check("拒绝非 JPEG data URI", not is_avatar_image("data:image/png;base64,AAAA"))
    check("拒绝 128×128", not is_avatar_image(data_uri(jpeg(128))))
    check("拒绝非 8bit 精度", not is_avatar_image(data_uri(jpeg(precision=12))))
    check("拒绝缺少 EOI", not is_avatar_image(data_uri(jpeg(with_eoi=False))))
    check("拒绝非法 base64", not is_avatar_image(AVATAR_PREFIX + "@@@@"))
    check("拒绝截断数据", not is_avatar_image(AVATAR_PREFIX + base64.b64encode(b"\xff\xd8").decode()))

    oversize = AVATAR_PREFIX + "A" * (MAX_ENCODED_LENGTH + 8)
    check("拒绝超限体积", not is_avatar_image(oversize))

    def main() -> int:
        report("头像校验")
        return 0
    main()


def _state_divergence() -> None:
    """状态模型漂移度量自检：只报**真差异**，传播窗口与订阅缺口都不算。

    ## 背景

    ``StateHub``（对外读模型）与 ``StateStore``（L1 基线）本该满足 ``Hub ⊆ L1``，
    偏离有三种，性质完全不同 —— 混在一起报会让告警失效：

    | 现象 | 含义 | 该不该告警 |
    |---|---|---|
    | Hub 有、L1 无 | 实体只写进 Hub 没进基线 | **该** |
    | 两边 state 不同，Hub 更新更晚 | 事件已到、L1 等批处理（16ms/4ms 批） | 不该 |
    | 两边 state 不同，Hub 不更新 | 两边应用了不同事件 | **该** |
    | L1 有、Hub 无 | Hub 只订阅 watched，预期内 | 不该（只作趋势量） |

    实测症状：修好判据前 ``stateMismatch: 9`` 全是 ``sensor.fnnas_cpu_*`` 这类每秒
    都在变的传感器 —— 每次采样几乎必然撞上传播窗口。代价是每次快照刷一条 WARNING，
    且 ``/metrics`` 的 ``state_divergence_state_mismatch`` 永久非零。

    本自检钉住四个判定，外加一条「宁可多报不可漏报」的兜底：时间戳缺失时按真差异算。

    用法：
        node ops/shared/py.mjs ops/checks/run_selftests.py --module maintenance_selftest
    """



    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.state.divergence import (
        compare_state_models,
        record_divergence,
    )

    T0 = '2026-11-30T10:00:00Z'
    T5 = '2026-11-30T10:00:05Z'


    def _l1(**entities: tuple[str, str]) -> list[dict]:
        """``_l1(entity_id=(state, last_updated))`` → ``get_all()`` 形状。"""
        return [
            {'entity_id': entity_id, 'state': state, 'last_updated': updated}
            for entity_id, (state, updated) in entities.items()
        ]


    def test_identical_models_are_clean() -> None:
        l1 = _l1(**{'light.a': ('on', T0), 'switch.b': ('off', T0)})
        hub = {'light.a': 'on', 'switch.b': 'off'}
        result = compare_state_models(hub, l1)
        check('完全一致时 total 为 0', result.total == 0)
        check('完全一致时三类计数都为 0',
              result.missing_in_l1_count == result.state_mismatch_count == result.pending_apply_count == 0)
        check('hubCount / l1Count 反映实际条数', (result.hub_count, result.l1_count) == (2, 2))


    def test_missing_in_l1_is_real_divergence() -> None:
        """Hub 是 L1 的子集：多出来只能是「事件进了 Hub 没进基线」，正是要抓的事故。"""
        l1 = _l1(**{'light.a': ('on', T0)})
        hub = {'light.a': 'on', 'switch.ghost': 'off'}
        result = compare_state_models(hub, l1)
        check('Hub 独有的实体计入 missingInL1', result.missing_in_l1 == ['switch.ghost'])
        check('missingInL1 计入 total', result.total == 1)


    def test_propagation_window_is_not_divergence() -> None:
        """核心回归：Hub 更新更晚 = 事件已到、L1 还没轮到批处理。"""
        l1 = _l1(**{'sensor.fnnas_cpu': ('42', T0)})
        hub = {'sensor.fnnas_cpu': '43'}
        result = compare_state_models(hub, l1, {'sensor.fnnas_cpu': T5})
        check('更新更晚不算 stateMismatch', result.state_mismatch_count == 0)
        check('单独计入 pendingApply', result.pending_apply == ['sensor.fnnas_cpu'])
        check('pendingApply 不计入 total', result.total == 0)
        # 指标也不能被它抬高：record_divergence 只认两个真差异计数
        before = dict(result.__dict__)
        record_divergence(result)
        check('记账不改变报告', result.__dict__ == before)


    def test_stale_hub_is_real_divergence() -> None:
        """Hub 更新**早于** L1：L1 应用了 Hub 没应用的事件，是真差异，不能被宽容掉。"""
        l1 = _l1(**{'sensor.x': ('new', T5)})
        hub = {'sensor.x': 'old'}
        result = compare_state_models(hub, l1, {'sensor.x': T0})
        check('Hub 更新更早计入 stateMismatch', result.state_mismatch_count == 1)
        check('不被误判为传播窗口', result.pending_apply_count == 0)
        check('计入 total', result.total == 1)


    def test_equal_timestamps_are_real_divergence() -> None:
        """同一时刻却不同 state：两边应用了不同事件（顺序反了或漏了一次）。"""
        l1 = _l1(**{'sensor.y': ('a', T0)})
        hub = {'sensor.y': 'b'}
        result = compare_state_models(hub, l1, {'sensor.y': T0})
        check('时间相同仍是真差异', result.state_mismatch_count == 1)
        check('时间相同不进传播窗口', result.pending_apply_count == 0)


    def test_subset_gap_is_expected() -> None:
        """L1 收全量、Hub 只收 watched：这个差距是设计，不是缺陷。"""
        l1 = _l1(**{'light.a': ('on', T0), 'sensor.hidden': ('1', T0), 'update.core': ('off', T0)})
        hub = {'light.a': 'on'}
        result = compare_state_models(hub, l1)
        check('L1 独有的实体计入 hubSubsetGap', result.hub_subset_gap_count == 2)
        check('hubSubsetGap 不计入 total', result.total == 0)


    def test_missing_timestamps_fail_loud() -> None:
        """时间戳缺失时判不了先后，必须按真差异报 —— 诊断工具宁多报不漏报。"""
        l1 = [
            {'entity_id': 'sensor.no_ts', 'state': 'old'},
            {'entity_id': 'sensor.bad_ts', 'state': 'old', 'last_updated': 'not-a-date'},
        ]
        hub = {'sensor.no_ts': 'new', 'sensor.bad_ts': 'new'}
        # 只有 Hub 侧给了时间戳，L1 侧缺失
        result = compare_state_models(hub, l1, {'sensor.no_ts': T5, 'sensor.bad_ts': T5})
        check('L1 时间戳缺失时按真差异报', result.state_mismatch_count == 2)
        check('缺失时不误判为传播窗口', result.pending_apply_count == 0)

        # 两侧都缺失（不传 hub_updates）也一样
        legacy = compare_state_models(hub, l1)
        check('不传 hub_updates 时保持旧行为', legacy.state_mismatch_count == 2)


    def test_report_payload_shape() -> None:
        """日志 / 面板字段名是契约：改名会让既有排障文档失效。"""
        l1 = _l1(**{'light.a': ('on', T0), 'sensor.p': ('1', T0)})
        hub = {'light.a': 'off', 'sensor.p': '2'}
        result = compare_state_models(hub, l1, {'light.a': T0, 'sensor.p': T5})
        payload = result.as_dict()
        for key in ('hubCount', 'l1Count', 'missingInL1', 'hubSubsetGap', 'stateMismatch', 'pendingApply', 'total'):
            check(f'payload 含 {key}', key in payload)
        check('payload 的 total 与属性一致', payload['total'] == result.total)
        check('samples 也带 pendingApply', 'pendingApply' in payload['samples'])
        check('样本被 SAMPLE_LIMIT 截断', len(payload['samples']['stateMismatch']) <= 10)


    def test_hub_projection_carries_updates() -> None:
        """Hub 侧必须能给出 last_updated，否则上面的判定永远退化成「全是真差异」。"""
        import asyncio
        import inspect

        from homeos.backend.api.modules.home_assistant.ha.integration.state_hub import StateHub

        method = getattr(StateHub, 'state_pairs_with_updates', None)
        check('StateHub 提供带时间戳的投影', method is not None)
        check('它是异步方法（与 state_pairs 同构）', inspect.iscoroutinefunction(method))

        # 真实替换一份状态，确认两个字典都覆盖同一批实体
        hub = StateHub()
        asyncio.run(
            hub.replace(
                [
                    {'entity_id': 'light.a', 'state': 'on', 'last_updated': T0},
                    {'entity_id': 'sensor.b', 'state': '7', 'last_changed': T5},
                ]
            )
        )
        states, updates = asyncio.run(hub.state_pairs_with_updates())
        check('状态投影覆盖全部实体', set(states) == {'light.a', 'sensor.b'})
        check('时间戳投影覆盖同一批实体', set(updates) == set(states))
        check('last_updated 原样透出', updates['light.a'] == T0)
        check('缺失 last_updated 时回退 last_changed', updates['sensor.b'] == T5)
        check('两者对得上', states['light.a'] == 'on' and states['sensor.b'] == '7')


    def test_sync_once_replaces_hub_before_l1_snapshot() -> None:
        """漂移采样挂在 L1 ``set_all`` 之后：Hub 必须先 ``replace``，否则 fnnas 类传感器刷假阳性。"""
        from pathlib import Path

        source = Path(__file__).resolve().parents[3] / 'homeos/backend/api/modules/home_assistant/ha/integration/service_sync.py'
        text = source.read_text(encoding='utf-8')
        # 只看 sync_once 里对账那段，避免命中其它 replace / notify。
        start = text.find('async def sync_once')
        check('能定位 sync_once', start >= 0)
        body = text[start : text.find('\n    def _load_connection', start)]
        replace_at = body.find('await self.state_hub.replace(')
        if replace_at < 0:
            replace_at = body.find('await self.state_hub.replace_normalized(')
        notify_at = body.find('await self._notify_state(\n                        "initial"')
        if notify_at < 0:
            notify_at = body.find("await self._notify_state(\n                        'initial'")
        check('sync_once 里有 Hub.replace / replace_normalized', replace_at >= 0)
        check('sync_once 里有 initial notify', notify_at >= 0)
        check('Hub.replace 在 initial notify 之前', 0 <= replace_at < notify_at)


    def main() -> int:
        test_identical_models_are_clean()
        test_missing_in_l1_is_real_divergence()
        test_propagation_window_is_not_divergence()
        test_stale_hub_is_real_divergence()
        test_equal_timestamps_are_real_divergence()
        test_subset_gap_is_expected()
        test_missing_timestamps_fail_loud()
        test_report_payload_shape()
        test_hub_projection_carries_updates()
        test_sync_once_replaces_hub_before_l1_snapshot()
        report('状态模型漂移')
        return 0
    main()


def _font_glyph_coverage() -> None:
    """内置中文字体的字形覆盖：比「文件存在」更强的唯一有用断言。

    回归背景：把内置字体从 ``.ttf`` 换成 ``.woff2``（体积从 17.8 MB/25.9 MB
    降到 8.5 MB/8.1 MB）。这类「换格式 / 重新压缩」最容易出的事故是**悄悄掉字**：

    - 转换时用了子集化工具却没保留全量字符 → 生僻字变豆腐块，且只有用户输入时才暴露；
    - 两个字体共用一个 catalog，编号/顺序被改 → 前端按 id 取到错的那份。

    所以这里不比对文件哈希（哈希会随压缩器版本变，永远对不上），而是比对**字形指纹**：
    ``glyph 数`` + ``cmap 条目数`` + ``unitsPerEm`` + 抽查一批常用汉字确实能映射到非空字形。

    字体清单以 ``assets/fonts/catalog.json`` 为准 —— 它是前端与后端共同消费的
    唯一真源（``/fonts`` 接口的内置段直接读它）。

    依赖：读 woff2 的 cmap 需要 fontTools + brotli（``homeos/backend/requirements-dev.txt``，
    CI 的 static job 也会装）。两者都不是运行期依赖，镜像里不装；本机缺工具时本自检跳过
    cmap 比对并打印安装命令，CI 里则直接失败 —— 不允许「装了依赖却静默少一条断言」。
    """


    import json
    import os
    import sys
    from pathlib import Path
    from typing import Any

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    #: cmap 校验的工具链：fontTools 读表、brotli 解 woff2 容器。两者都**不是**运行期依赖（镜像不装），只由 ``homeos/backend/requirements-dev.txt`` 与 CI 的 static job 装上。
    _FONT_TOOLS_HINT = "pip install -r homeos/backend/requirements-dev.txt"

    FONT_DIR = ROOT / "homeos" / "assets" / "fonts"
    CATALOG = FONT_DIR / "catalog.json"

    #: 抽查字符：覆盖常用汉字、标点、阿拉伯数字与拉丁字母，以及两个容易掉的高频字。
    PROBE_CHARS = (
        "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞"
    )

    #: 去重后的抽查集合（同一个字重复出现只算一次）。
    PROBE_SET = tuple(dict.fromkeys(PROBE_CHARS))

    #: 允许缺失的极少数符号（字体本身不承诺覆盖）：不因此判失败。
    _IGNORED = {0xFEFF}


    def _catalog() -> dict:
        check("字体清单存在", CATALOG.is_file(), str(CATALOG))
        return json.loads(CATALOG.read_text(encoding="utf-8"))


    def _fonts(catalog: dict) -> list[dict]:
        fonts = catalog.get("fonts") if isinstance(catalog, dict) else catalog
        check("清单里有字体条目", bool(fonts), repr(type(fonts)))
        return list(fonts or [])


    def _font_tools_available() -> bool:
        """cmap 校验需要 fontTools（+ brotli 解 woff2 容器）。缺失时按门禁约定分流。

        - CI（``HOMEOS_GATE_CONTEXT=ci``）：直接失败。CI 的 static job 会装这两个包，
          装完还缺就是门禁配置断了 —— 放过等于把「掉字」这条断言静默删掉。
        - 本机：打印安装命令后跳过。干净检出不该因为「没装 dev 工具」变成红灯（同
          shellcheck / actionlint 缺工具的口径）。
        """
        try:
            import brotli  # noqa: F401  # pyright: ignore[reportUnusedImport, reportMissingImports]
            import fontTools.ttLib  # noqa: F401  # pyright: ignore[reportUnusedImport, reportMissingImports]
        except ModuleNotFoundError:
            if os.environ.get("HOMEOS_GATE_CONTEXT") == "ci":
                check("fontTools 与 brotli 可用", False, _FONT_TOOLS_HINT)
            print(f"  跳过 cmap 覆盖校验：{_FONT_TOOLS_HINT}", file=sys.stderr)
            return False
        return True


    def _fingerprint(path: Path) -> dict:
        from fontTools.ttLib import TTFont  # pyright: ignore[reportMissingImports]

        font = TTFont(str(path), lazy=True)
        try:
            cmap: dict[int, str] = {}
            for table in font["cmap"].tables:
                cmap.update(table.cmap)
            # fontTools 的表对象在静态类型里是泛化对象，成员名不可见。
            head_table: Any = font["head"]
            return {
                "glyphs": len(font.getGlyphOrder()),
                "cmap": len(cmap),
                "unitsPerEm": int(head_table.unitsPerEm),
                "cmap_table": cmap,
            }
        finally:
            font.close()


    def _is_cjk(entry: dict) -> bool:
        blob = f"{entry.get('id', '')} {entry.get('name', '')} {entry.get('label', '')}".lower()
        return any(token in blob for token in ("wenkai", "lxgw", "noto", "sans-sc", "文楷", "黑体", "中"))


    def test_files_and_format() -> None:
        for entry in _fonts(_catalog()):
            name = entry.get("file")
            check(f"条目声明了 file（{entry.get('id')}）", bool(name), repr(entry))
            path = FONT_DIR / str(name)
            check(f"字体文件存在 {name}", path.is_file(), str(path))
            # 内置字体一律 woff2：留.ttf 会让首屏多传一倍字节。
            check(f"字体是 woff2 容器 {name}", path.suffix.lower() in {".woff2", ".woff"}, path.suffix)


    def test_cjk_coverage() -> bool:
        """中文字体必须覆盖抽查字符集：任何一个缺失都说明转换掉了字。

        返回是否真的做了 cmap 比对：没有 fontTools 时只能验「文件存在 + 是 woff2」。
        """
        cjk_entries = [entry for entry in _fonts(_catalog()) if _is_cjk(entry)]
        check("清单里有中文字体", len(cjk_entries) > 0, repr([entry.get("id") for entry in _fonts(_catalog())]))
        if not _font_tools_available():
            return False
        for entry in cjk_entries:
            path = FONT_DIR / str(entry.get("file"))
            if not path.is_file():
                continue
            fingerprint = _fingerprint(path)
            cmap = fingerprint["cmap_table"]
            check(f"{entry.get('file')} 字形数合理", fingerprint["glyphs"] > 10_000, str(fingerprint["glyphs"]))
            check(f"{entry.get('file')} cmap 条目合理", fingerprint["cmap"] > 5_000, str(fingerprint["cmap"]))
            check(f"{entry.get('file')} unitsPerEm 合法", 16 <= fingerprint["unitsPerEm"] <= 4096)
            missing = [
                character
                for character in PROBE_SET
                if ord(character) not in cmap and ord(character) not in _IGNORED
            ]
            check(
                f"{entry.get('file')} 覆盖抽查汉字",
                missing == [],
                f"缺失 {len(missing)} 个：{''.join(missing[:20])}",
            )
        return True


    def test_ids_unique() -> None:
        ids = [str(entry.get("id")) for entry in _fonts(_catalog())]
        check("字体 id 唯一", len(ids) == len(set(ids)), str(sorted(ids)))
        check("字体 id 非空", all(ids), str(ids))


    def main() -> int:
        test_files_and_format()
        covered = test_cjk_coverage()
        test_ids_unique()
        # 跳过时把「只验了哪些」写进 report 那一行：门禁日志里 PASS 的项数会立刻显示缺口，而不是让人以为 cmap 覆盖也过了。
        report("内置字体字形覆盖" + ("" if covered else "（未装 fontTools，仅验文件与格式）"))
        return 0
    main()


def _retention_log_maintenance() -> None:
    """日志库附加维护的触发口径与 auto_vacuum 诊断（retention B14）。

    回归背景：触发量原先只统计 ``eventLog``（万行级），而日志库的体积主体是
    ``agent_context_timeline``（保留策略每轮删数千行）。阈值永远打不到 → 附加维护
    从不执行 → 删除留下的空闲页永久沉淀（实测 1.4 GB 的库里有 768 MB 是空洞）。

    这里钉住三件事：

    1. 触发量含设备时序、且不混入主库的 ``notification``；
    2. 未配置时默认 ``incremental``（``light`` 一行空间都不还）；
    3. ``auto_vacuum=0`` 的老库上 ``incremental_vacuum`` 是空操作，诊断必须返回 False
       并只告警一次，修复命令里带文件路径。
    """

    import os
    import tempfile

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup.retention import service as retention

    keys = retention._LOG_DB_RETENTION_KEYS
    check("触发量包含设备时序", "deviceTimeline" in keys, str(keys))
    check("触发量按日志库算，不混主库表", "notification" not in keys, str(keys))

    saved = os.environ.pop(retention.RETENTION_VACUUM_MODE_ENV, None)
    try:
        check("默认维护策略 incremental", retention.resolve_vacuum_mode() == "incremental")
        os.environ[retention.RETENTION_VACUUM_MODE_ENV] = "light"
        check("显式 light 仍生效", retention.resolve_vacuum_mode() == "light")
        os.environ[retention.RETENTION_VACUUM_MODE_ENV] = "bogus"
        check("非法值回退默认", retention.resolve_vacuum_mode() == "incremental")
    finally:
        os.environ.pop(retention.RETENTION_VACUUM_MODE_ENV, None)
        if saved is not None:
            os.environ[retention.RETENTION_VACUUM_MODE_ENV] = saved

    from sqlalchemy import create_engine

    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "logs.db")
        # 先造成「老库」形态：auto_vacuum=0 建库（默认值），此后连接级 PRAGMA 不会改它。
        setup = create_engine(f"sqlite:///{path}")
        with setup.connect() as conn:
            conn.exec_driver_sql("PRAGMA auto_vacuum=0")
            conn.exec_driver_sql("CREATE TABLE t(x)")
            conn.commit()
        setup.dispose()

        engine = create_engine(f"sqlite:///{path}")
        retention._AUTO_VACUUM_WARNED = False
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            check(
                "auto_vacuum=0 时不执行增量回收",
                retention._auto_vacuum_ready(conn, "incremental") is False,
            )
            check("诊断只告警一次", retention._AUTO_VACUUM_WARNED is True)
            fix = retention._describe_auto_vacuum_fix(conn)
            check("修复命令带文件路径", path in fix, fix)
            check("修复命令切成 INCREMENTAL", "auto_vacuum=INCREMENTAL" in fix, fix)
            conn.exec_driver_sql("PRAGMA auto_vacuum=INCREMENTAL")
            conn.exec_driver_sql("VACUUM")
            check(
                "迁移后可执行增量回收",
                retention._auto_vacuum_ready(conn, "incremental") is True,
            )
        engine.dispose()

    report("日志库附加维护")


def main() -> int:
    _text_compression()
    _disk_quota()
    _automation_draft_ownership()
    _profile_avatar()
    _state_divergence()
    _font_glyph_coverage()
    _retention_log_maintenance()
    report("存储与维护")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
