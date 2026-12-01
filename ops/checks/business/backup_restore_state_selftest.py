#!/usr/bin/env python3
"""备份恢复的目录守卫：符号链接与「快照缓存沿用旧内容」两件事。

回归背景（0.9.1 的两条修复）：

1. **特殊目录名**：``data_dir`` 本身是符号链接时，恢复会按顶层条目整块移动，
   而回滚按旧路径操作 —— 数据既不在原位也不在链接目标里。备份侧同样要拒绝
   （遍历时遇到软链会读到链接目标，包里就会混进体积不可控的外部内容）。
2. **恢复后沿用旧内容**：整库换掉之后，进程内还有三样东西属于旧库：
   HA 关注实体集合、相机快照缓存、文档修订号缓存。不清就会「新库配旧画面」。

这里只断言**守卫本身**（不跑真备份）：真备份的往返流程在 ``backup_selftest``。
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from types import SimpleNamespace

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.backup.business_backup import (
    BackupError,
    _data_files,
    _require_plain_data_dir,
)


def _settings(data_dir: Path) -> SimpleNamespace:
    return SimpleNamespace(data_dir=data_dir, backups_dir=data_dir / "backups")


def test_plain_data_dir_accepts() -> None:
    with tempfile.TemporaryDirectory() as raw:
        data_dir = Path(raw) / "data"
        data_dir.mkdir()
        _require_plain_data_dir(_settings(data_dir))
        check("普通目录放行", True)


def test_plain_data_dir_rejects_symlink() -> None:
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        real = root / "real-data"
        real.mkdir()
        linked = root / "data"
        linked.symlink_to(real, target_is_directory=True)
        try:
            _require_plain_data_dir(_settings(linked))
        except BackupError as error:
            check("符号链接数据目录被拒绝", "符号链接" in str(error), str(error))
            check("文案说明是恢复路径", "恢复" in str(error), str(error))
        else:
            raise AssertionError("符号链接数据目录未被拒绝")


def test_backup_rejects_symlink_entry() -> None:
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        data_dir = root / "data"
        data_dir.mkdir()
        (data_dir / "keep.txt").write_text("payload", encoding="utf-8")
        outside = root / "outside.txt"
        outside.write_text("outside", encoding="utf-8")
        (data_dir / "linked.txt").symlink_to(outside)
        try:
            _data_files(_settings(data_dir))
        except BackupError as error:
            check("备份遇到符号链接即拒绝", "符号链接" in str(error), str(error))
        else:
            raise AssertionError("备份未拒绝符号链接条目")


def test_backup_ignores_backups_dir() -> None:
    """备份目录在数据目录内部时不能被装进包里（否则体积逐次翻倍）。"""
    with tempfile.TemporaryDirectory() as raw:
        data_dir = Path(raw) / "data"
        backups = data_dir / "backups"
        backups.mkdir(parents=True)
        (data_dir / "keep.txt").write_text("payload", encoding="utf-8")
        (backups / "old.zip").write_text("old", encoding="utf-8")
        entries = _data_files(_settings(data_dir))
        relatives = sorted(relative for _path, relative in entries)
        check("数据文件被收集", relatives == ["keep.txt"], repr(relatives))


def test_reset_hook_present() -> None:
    """整库替换后的重置钩子必须在 HA 服务上存在（恢复流程会按名字探测它）。"""
    from homeos.backend.src.domains.ha.integration.service_sync import HASyncMixin

    check("HA 服务提供 reset_persistent_entity_ids", hasattr(HASyncMixin, "reset_persistent_entity_ids"))
    check("HA 服务提供 refresh_persistent_entity_ids", hasattr(HASyncMixin, "refresh_persistent_entity_ids"))


def test_revision_cache_bounded() -> None:
    """修订号缓存必须有上限：0.9.0 的无界 dict 会在热更新后只涨不落。"""
    from homeos.backend.src.platform.core.http.revision_cache import DEFAULT_LIMIT, RevisionCache

    cache: RevisionCache[str, int] = RevisionCache(limit=4)
    for index in range(10):
        cache.put(f"key-{index}", index)
    check("容量被压到上限", len(cache) == 4, str(len(cache)))
    check("最新键仍在", cache.get("key-9") == 9)
    check("最旧键已淘汰", cache.get("key-0") is None)
    check("默认上限为正", DEFAULT_LIMIT > 0, str(DEFAULT_LIMIT))


def main() -> int:
    test_plain_data_dir_accepts()
    test_plain_data_dir_rejects_symlink()
    test_backup_rejects_symlink_entry()
    test_backup_ignores_backups_dir()
    test_reset_hook_present()
    test_revision_cache_bounded()
    report("备份恢复目录守卫")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
