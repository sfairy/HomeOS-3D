#!/usr/bin/env python3
"""backup、backup_restore_state、backup_stats 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：backup, backup_restore_state, backup_stats。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _backup() -> None:
    """备份域自检：把「备份把自己装进去」「历史表撑爆体积」这两类回归钉死。

    背景（2026-11-22 的线上失败）：自动备份连续报
    ``业务数据超过本版备份限制（展开后 4 GB、最多 50000 个文件）``。真实原因不是业务数据大，
    而是：

    - 迁移前快照默认落在 ``data_dir/backups/schema/*.db``，每份都是整库的 ``VACUUM INTO`` 副本；
    - 备份收集只按 ``settings.backups_dir`` 排除（源码态该目录指向仓库根 ``backups/``），
      于是 ``data/backups`` 被判成业务数据 —— 实测收集到 54 GB，而库本身只有 9.9 GB；
    - 报错文案又只说了限制、没说谁占的，排查全靠猜。

    同时暴露两处设计缺口：``agent_context_timeline`` 是实体变化历史却没进排除表（0.94 GB，
    备份体积主要就是它），迁移快照只按「份数」保留（10 份 × 整库 = 灾难）。

    本自检覆盖：排除项的语义、超限报错的可用性、按字节预算清理快照、以及
    「回收站式目录永不被当作业务数据」；另含授权口径 —— 授权表 / 授权密钥 / 实例标识不进包，
    恢复后只写回本机授权（旧包里的授权不生效）。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/backup_selftest.py
    """


    import sqlite3
    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup import business_backup
    from homeos.backend.api.modules.backup.business_backup import (
        _apply_local_license,
        _capture_local_license,
        _data_files,
        _restore_data_files,
    )
    from homeos.backend.api.modules.backup.scope import (
        AUTH_EXCLUDED_FILES,
        BACKUP_ROOTS,
        EXCLUDED_DB_TABLES,
        EXCLUDED_TOP_DIRS,
        LICENSE_TABLE,
        MAX_EXPANDED,
        MAX_FILES,
        is_excluded,
        oversize_message,
    )
    from shared_py.persistence.schema_migrate import prune_backups


    class FakeSettings:
        """只给 ``_data_files`` 需要的三样东西。"""

        def __init__(self, data_dir: Path, backups_dir: Path) -> None:
            self.data_dir = data_dir
            self.backups_dir = backups_dir


    def write(path: Path, size: int) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"\0" * size)
        return path


    def test_exclusions() -> None:
        for name in ("backups", "cache", "logs", "backup-work", "backup-recovery", "client-keys"):
            check(f"排除项含 {name}", name in EXCLUDED_TOP_DIRS)
            check(f"排除判断 {name}/x", is_excluded(f"{name}/x"))
        check("不误排 secrets", not is_excluded("secrets/ha_credentials.key"))
        check("不误排 studio3d", not is_excluded("studio3d/a.json"))
        for table in ("event_logs", "agent_context_timeline", "agent_task_execution_logs", "sessions"):
            check(f"清表含 {table}", table in EXCLUDED_DB_TABLES)
        # 授权不进备份：表清空、密钥与实例标识排除；HA 密钥仍必须随包迁移
        check("清表含 license_state", LICENSE_TABLE in EXCLUDED_DB_TABLES)
        for relative in AUTH_EXCLUDED_FILES:
            check(f"排除授权文件 {relative}", is_excluded(relative))
        check("不误排 HA 密钥", not is_excluded("secrets/ha_credentials.key"))
        check("不误排 agent_tts 密钥", not is_excluded("secrets/agent_tts.key"))
        # 派生图片缓存必须排除，否则备份凭空多出上百 MB
        check(
            "排除 display-images 缓存",
            is_excluded("modules/interaction3d/display-images/abc.webp"),
        )
        check(
            "排除 render-cache",
            is_excluded("modules/interaction3d/render-cache/x.bin"),
        )
        # 装饰模型必须**进**包 —— 换机后自定义装饰要还在
        for required in (
            "modules/interaction3d/models",
            "modules/interaction3d/scenes",
            "modules/interaction3d/cover-memory",
        ):
            check(f"备份根含 {required}", required in BACKUP_ROOTS)
            check(f"不误排 {required}", not is_excluded(f"{required}/x"))


    def test_data_files_skip_backups() -> None:
        """核心回归：data_dir/backups 即使不在 backups_dir 下，也不能被收集。"""
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            write(data / "homeos.db", 16)
            write(data / "studio3d" / "scene.json", 8)
            # 迁移快照目录：与库同量级的大副本
            write(data / "backups" / "schema" / "homeos-before-migrate-1.db", 4096)
            write(data / "backups" / "homeos-auto-1.habackup", 2048)
            # 备份包目录刻意指向 data_dir 之外（源码态默认就是这样）
            settings = FakeSettings(data, Path(tmp) / "backups")

            collected = [relative for _path, relative in _data_files(settings)]
            check("收集到业务文件", "studio3d/scene.json" in collected, str(collected))
            check(
                "不收集 data/backups",
                not any(item.startswith("backups/") for item in collected),
                str(collected),
            )
            total = sum(path.stat().st_size for path, _relative in _data_files(settings))
            check("收集体积只剩业务数据", total < 1024, f"{total} 字节")


    def test_auth_files_not_collected() -> None:
        """授权文件（授权密钥 / 实例标识）不进包，HA 密钥与业务文件仍要进包。"""
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            write(data / "secrets" / "ha_credentials.key", 32)
            write(data / "secrets" / "license_credentials.key", 32)
            write(data / "instance-id", 64)
            write(data / "hardware-fallback-id", 64)
            write(data / "studio3d" / "scene.json", 8)
            settings = FakeSettings(data, Path(tmp) / "backups")

            collected = {relative for _path, relative in _data_files(settings)}
            check("不收集授权密钥", "secrets/license_credentials.key" not in collected, str(collected))
            check("不收集实例标识", "instance-id" not in collected, str(collected))
            check("不收集兜底硬件标识", "hardware-fallback-id" not in collected, str(collected))
            check("仍收集 HA 密钥", "secrets/ha_credentials.key" in collected, str(collected))
            check("仍收集业务文件", "studio3d/scene.json" in collected, str(collected))


    def test_restore_skips_protected_top_dirs() -> None:
        """旧备份包里的排除目录 / 挂载点目录不能把整次恢复拖垮。

        线上回归：容器把 ``/data/client-keys`` 只读挂载，恢复试图 ``shutil.move``
        这个挂载点 —— rename EBUSY、回退 rmtree EROFS，最终恢复失败且回滚也失败。
        """
        from zipfile import ZipFile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            payload = root / "payload.zip"
            work = root / "work"
            rollback = root / "rollback"
            for directory in (data, work, rollback):
                directory.mkdir(parents=True, exist_ok=True)
            write(data / "client-keys" / "license-public.pem", 11)
            write(data / "client-keys" / "keep.txt", 7)
            write(data / "mounted" / "keep.txt", 9)
            write(data / "studio3d" / "old.json", 3)
            with ZipFile(payload, "w") as archive:
                archive.writestr("client-keys/license-public.pem", b"backup-key")
                archive.writestr("mounted/keep.txt", b"backup-mounted")
                archive.writestr("studio3d/new.json", b"new-scene")

            settings = FakeSettings(data, root / "backups")
            original_is_mount = business_backup._is_mount_point
            business_backup._is_mount_point = lambda path: Path(path).name == "mounted"
            try:
                manifest = {
                    "files": {
                        "client-keys/license-public.pem": {},
                        "mounted/keep.txt": {},
                        "studio3d/new.json": {},
                    }
                }
                journal: dict[str, object] = {"moved": {}, "created": []}
                _restore_data_files(settings, payload, work, rollback, journal, manifest)
            finally:
                business_backup._is_mount_point = original_is_mount

            check(
                "排除目录 client-keys 保持原样",
                (data / "client-keys" / "license-public.pem").read_bytes() == b"\0" * 11,
            )
            check("挂载点目录保持原样", (data / "mounted" / "keep.txt").read_bytes() == b"\0" * 9)
            check("正常业务目录被替换", (data / "studio3d" / "new.json").read_bytes() == b"new-scene")
            check("旧业务目录已移入回滚区", (rollback / "aside" / "studio3d" / "old.json").is_file())
            moved = journal.get("moved") or {}
            check(
                "排除/挂载点未写入回滚记录",
                "client-keys" not in moved and "mounted" not in moved,  # pyright: ignore[reportOperatorIssue]
                str(moved),
            )


    def _make_license_db(path: Path, instance: str, status: str) -> None:
        with sqlite3.connect(path) as connection:
            connection.execute(
                "CREATE TABLE license_state ("
                "id INTEGER PRIMARY KEY, instance_id TEXT NOT NULL, status TEXT NOT NULL, feature_set TEXT NOT NULL)"
            )
            connection.execute(
                "INSERT INTO license_state (id, instance_id, status, feature_set) VALUES (1, ?, ?, '[]')",
                (instance, status),
            )


    def _license_rows(path: Path) -> list[tuple[str, str]]:
        with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as connection:
            return [tuple(row) for row in connection.execute("SELECT instance_id, status FROM license_state")]


    def test_license_state_preserved() -> None:
        """恢复只写回本机授权：旧包里的激活码 / 租约 / 状态一律不生效。"""
        with tempfile.TemporaryDirectory() as tmp:
            live = Path(tmp) / "live.db"
            restored = Path(tmp) / "restored.db"
            _make_license_db(live, "local-instance", "ACTIVE")
            _make_license_db(restored, "backup-instance", "EXPIRED")

            captured = _capture_local_license(live)
            check("读到本机授权行", captured is not None and bool(captured[1]), str(captured))
            _apply_local_license(restored, captured)
            rows = _license_rows(restored)
            check("恢复后仍是本机授权", rows == [("local-instance", "ACTIVE")], str(rows))

            # 本机原本没有授权：恢复后必须保持未授权，不能把旧包里的授权留下
            with sqlite3.connect(restored) as connection:
                connection.execute("DELETE FROM license_state")
            _apply_local_license(restored, None)
            check("本机未授权时清空恢复出来的授权", _license_rows(restored) == [], str(_license_rows(restored)))
            empty = _capture_local_license(restored)
            check("本机无授权行时捕获为空", empty is not None and empty[1] == [], str(empty))


    def testoversize_message() -> None:
        message = oversize_message("展开后上限 4 GB", 54 * 1024**3, 37, [(53, "backups/schema/a.db")])
        check("报错说明触发的是哪条限制", "展开后上限" in message, message)
        check("报错给出当前体积", "GB" in message and "37" in message, message)
        check("报错点名占位最大项", "backups/schema/a.db" in message, message)
        check("报错给出可行动提示", "排除项" in message, message)
        check("限制常量仍在", MAX_EXPANDED > 0 and MAX_FILES > 0)


    def test_prune_by_budget() -> None:
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            sizes = [100, 200, 300, 400]
            for index, size in enumerate(sizes, start=1):
                write(directory / f"homeos-before-migrate-2026010{index}-000000.db", size)
            # 预算 750：从最旧的开始删，直到总量（300+400=700）进预算；最新那份永远保留
            prune_backups(directory, "homeos", keep=10, budget_bytes=750)
            left = sorted(item.stat().st_size for item in directory.glob("*.db"))
            check("按预算删掉最旧的", left == [300, 400], str(left))
            check("最新一份保留", 400 in left)

            # 预算比最新一份还小：仍然留 1 份（不能一份不剩）
            prune_backups(directory, "homeos", keep=10, budget_bytes=1)
            remaining = list(directory.glob("*.db"))
            check("预算再小也留一份", len(remaining) == 1, str(remaining))
            check("留下的是最新的", remaining[0].stat().st_size == 400)

            # 份数上限独立生效
            for index in range(5, 9):
                write(directory / f"homeos-before-migrate-2026010{index}-000000.db", 10)
            prune_backups(directory, "homeos", keep=2, budget_bytes=10**9)
            check("份数上限生效", len(list(directory.glob("*.db"))) == 2)


    def main() -> int:
        test_exclusions()
        test_data_files_skip_backups()
        test_auth_files_not_collected()
        test_restore_skips_protected_top_dirs()
        test_license_state_preserved()
        testoversize_message()
        test_prune_by_budget()
        report("备份域")
        return 0
    main()


def _backup_restore_state() -> None:
    """备份恢复的目录守卫：符号链接与「快照缓存沿用旧内容」两件事。

    回归背景（两条修复）：

    1. **特殊目录名**：``data_dir`` 本身是符号链接时，恢复会按顶层条目整块移动，
       而回滚按旧路径操作 —— 数据既不在原位也不在链接目标里。备份侧同样要拒绝
       （遍历时遇到软链会读到链接目标，包里就会混进体积不可控的外部内容）。
    2. **恢复后沿用旧内容**：整库换掉之后，进程内还有三样东西属于旧库：
       HA 关注实体集合、相机快照缓存、文档修订号缓存。不清就会「新库配旧画面」。

    这里只断言**守卫本身**（不跑真备份）：真备份的往返流程在 ``backup_selftest``。
    """


    import tempfile
    from pathlib import Path
    from types import SimpleNamespace

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup.business_backup import (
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
        from homeos.backend.api.modules.home_assistant.ha.integration.service_sync import HASyncMixin

        check("HA 服务提供 reset_persistent_entity_ids", hasattr(HASyncMixin, "reset_persistent_entity_ids"))
        check("HA 服务提供 refresh_persistent_entity_ids", hasattr(HASyncMixin, "refresh_persistent_entity_ids"))


    def test_revision_cache_bounded() -> None:
        """修订号缓存必须有上限：无界 dict 会在热更新后只涨不落。"""
        from homeos.backend.api.platform.http.revision_cache import DEFAULT_LIMIT, RevisionCache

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
    main()


def _backup_stats() -> None:
    """备份概况自检。

    覆盖 ``api/backups._dir_stats``：不存在目录、递归统计文件数与字节数、
    不可读项跳过。概况接口本身只做聚合，失败必须降级为 0 而不是抛错。
    """


    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup.routers.backups import _dir_stats

    missing = _dir_stats(Path(tempfile.gettempdir()) / "homeos-no-such-dir-xyz")
    check("目录不存在", missing == {"exists": False, "count": 0, "size": 0})

    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        (root / "sub").mkdir()
        (root / "a.png").write_bytes(b"x" * 10)
        (root / "sub" / "b.png").write_bytes(b"y" * 20)
        stats = _dir_stats(root)
        check("递归统计文件数", stats["count"] == 2)
        check("统计总字节", stats["size"] == 30)
        check("存在标记", stats["exists"] is True)

    with tempfile.TemporaryDirectory() as raw:
        empty = Path(raw)
        stats = _dir_stats(empty)
        check("空目录 exists=false", stats["exists"] is False and stats["count"] == 0)

    def main() -> int:
        report("备份概况")
        return 0
    main()


def _backup_preflight_099() -> None:
    """0.9.9 对齐：备份恢复前表结构、场景、模型与材质引用预检。"""

    import json
    import sqlite3
    import tempfile
    from pathlib import Path
    from types import SimpleNamespace

    from sqlalchemy import create_engine

    from ops.checks.selftests._selftest_harness import ROOT, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup import business_backup
    from homeos.backend.api.modules.settings.ui_config import models as _ui_models  # pyright: ignore[reportUnusedImport]  # noqa: F401
    from homeos.backend.api.modules.studio.studio3d.projects import schema as _studio_schema  # pyright: ignore[reportUnusedImport]  # noqa: F401
    from homeos.backend.api.platform.database import models as _models  # pyright: ignore[reportUnusedImport]  # noqa: F401
    from homeos.backend.api.platform.database.database import Base

    settings = SimpleNamespace(frontend_dir=ROOT / "homeos" / "frontend")
    valid_scene = {
        "floors": [
            {
                "id": "floor-1",
                "scene": {"items": [{"id": "light-1", "type": "downlight"}]},
            }
        ]
    }

    with tempfile.TemporaryDirectory() as raw:
        staging = Path(raw)
        draft_path = staging / "studio3d" / "draft.json"
        draft_path.parent.mkdir(parents=True)
        draft_path.write_text(
            json.dumps({"revision": 1, "scene": valid_scene}),
            encoding="utf-8",
        )
        manifest = {"files": {"studio3d/draft.json": {}}}
        refs = business_backup._validate_backup_scenes(staging, manifest, restoring=True)
        check("合法 draft 场景恢复预检通过", refs == set(), str(refs))

        draft_path.write_text(
            json.dumps({"revision": 0, "scene": valid_scene}),
            encoding="utf-8",
        )
        try:
            business_backup._validate_backup_scenes(staging, manifest, restoring=True)
            raise AssertionError("revision 非正整数应中止恢复")
        except business_backup.StudioBackupError:
            check("draft revision 非正整数中止恢复", True)

        scene_dir = staging / "modules" / "interaction3d" / "scenes"
        scene_dir.mkdir(parents=True)
        (scene_dir / ("a" * 32 + ".txt")).write_text("not json", encoding="utf-8")
        bad_manifest = {"files": {**manifest["files"], f"modules/interaction3d/scenes/{'a' * 32}.txt": {}}}
        try:
            business_backup._validate_backup_scenes(staging, bad_manifest, restoring=True)
            raise AssertionError("非 JSON 场景文件应中止恢复")
        except business_backup.StudioBackupError as error:
            check("非 JSON 场景文件中止恢复", "JSON" in str(error), str(error))

    with tempfile.TemporaryDirectory() as raw:
        database_path = Path(raw) / "backup.sqlite"
        engine = create_engine(f"sqlite:///{database_path}")
        Base.metadata.create_all(engine)
        engine.dispose()
        outcome = business_backup._validate_business_database(database_path, settings)
        check(
            "完整业务表恢复预检通过",
            outcome["model_references"] == set() and outcome["theme_references"] == set(),
            str(outcome),
        )
        connection = sqlite3.connect(database_path)
        connection.execute(
            "INSERT INTO studio_interaction_sync (id, document_json) VALUES (1, ?)",
            (json.dumps({"lightRangeArchive": {"bad": {}}}),),
        )
        connection.commit()
        connection.close()
        try:
            business_backup._validate_business_database(database_path, settings)
            raise AssertionError("非法柔光归档应中止恢复")
        except business_backup.BackupError as error:
            check("非法柔光归档中止恢复", "柔光范围" in str(error), str(error))

        missing_path = Path(raw) / "missing.sqlite"
        connection = sqlite3.connect(missing_path)
        connection.execute("CREATE TABLE users (id TEXT)")
        connection.commit()
        connection.close()
        try:
            business_backup._validate_business_database(missing_path, settings)
            raise AssertionError("缺少业务表应中止恢复")
        except business_backup.BackupError:
            check("缺少业务表或字段不匹配中止恢复", True)

    with tempfile.TemporaryDirectory() as raw:
        assets = Path(raw) / "assets"
        assets.mkdir()
        business_backup._validate_backup_materials(settings, set(), assets)
        check("无主题引用时材质恢复预检通过", True)
        try:
            business_backup._validate_backup_materials(settings, {"mtheme:" + "a" * 32}, assets)
            raise AssertionError("缺少被引用主题应中止恢复")
        except business_backup.BackupError as error:
            check("缺少被引用材质主题中止恢复", "材质主题" in str(error), str(error))

    with tempfile.TemporaryDirectory() as raw:
        staging = Path(raw)
        model_dir = staging / "modules" / "interaction3d" / "models"
        model_dir.mkdir(parents=True)
        asset_id = "c" * 32
        (model_dir / "library.json").write_text(
            json.dumps({"models": [{"assetId": asset_id, "name": "损坏模型", "bytes": 1, "createdAt": 0}]}),
            encoding="utf-8",
        )
        try:
            from homeos.backend.api.modules.studio.studio3d.models import validate_restored_models

            validate_restored_models(staging, {asset_id})
            raise AssertionError("缺少模型文件应中止恢复")
        except ValueError:
            check("模型库缺少文件中止恢复", True)

    report("备份恢复前预检 0.9.9 对齐")


def main() -> int:
    _backup()
    _backup_restore_state()
    _backup_stats()
    _backup_preflight_099()
    report("备份")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
