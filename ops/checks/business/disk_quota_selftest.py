#!/usr/bin/env python3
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

from __future__ import annotations

import sys
import tempfile
import time
from pathlib import Path

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.api import assets as assets_module
from homeos.backend.src.domains.studio3d import models as model_module
from homeos.backend.src.domains.studio3d.models import TOMBSTONE_TTL_SECONDS, ModelLibrary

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

        # 200 墓碑 + 200 新模型 = 400 > 300：超出配额。
        # 但墓碑还在保留期内，回收不掉，所以必须拒绝 —— 而不是把盘塞到 400。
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

    from homeos.backend.src.domains.retention.service import DatabaseRetentionService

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
    # 按「典型照片」而不是「满额单文件」算：20 MiB 是给 4K 壁纸留的余量，
    # 拿它乘张数会得出 10 GiB 这种没人会真去传的需求。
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


if __name__ == '__main__':
    sys.exit(main())
