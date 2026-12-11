#!/usr/bin/env python3
"""场景版本闸门自检：客户端上报的 ``schemaVersion`` 只能落在受支持区间。

钉住的缺陷：``_schema_version()`` 曾把任意整数直接落库 —— 旧客户端可以把 1 写进
默认 8 的库，两次保存后同一项目的版本会来回抖。这里断言四类输入的实际去向。
"""

from __future__ import annotations

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.studio3d import versioning
from homeos.backend.src.platform.core.http.errors import BusinessException


def main() -> None:
    # 当前版本原样通过。
    check("当前版本通过", versioning.resolve_scene_version({"schemaVersion": 8}, 8) == 8)

    # 未带版本 / 非法类型：回落到调用方给的 fallback（旧行为不变）。
    check("缺字段回落", versioning.resolve_scene_version({}, 8) == 8)
    check("字符串回落", versioning.resolve_scene_version({"schemaVersion": "8"}, 8) == 8)
    check("布尔不当作整数", versioning.resolve_scene_version({"schemaVersion": True}, 8) == 8)

    # 支持区间外一律拒绝，且错误类型是业务异常（前端能拿到稳定错误体）。
    for bad in (1, 7, 9, 99):
        try:
            versioning.resolve_scene_version({"schemaVersion": bad}, 8)
        except BusinessException as error:
            check(f"v{bad} 被拒绝", "场景版本" in str(error))
        else:
            raise AssertionError(f"v{bad} 应被拒绝却通过了")

    # 迁移链：当前没有存量旧版本，空链必须明说而不是静默升级。
    try:
        versioning.migrate_scene({}, 7)
    except versioning.UnsupportedSceneVersion:
        check("缺迁移实现即拒绝", True)
    else:
        raise AssertionError("缺迁移实现时应拒绝")

    # 迁移链能逐级推进（用临时迁移验证机制本身）。
    versioning.MIGRATIONS[7] = lambda scene: {**scene, "migrated": True}
    try:
        migrated = versioning.migrate_scene({}, 7)
        check("迁移链逐级推进", migrated.get("migrated") is True)
    finally:
        versioning.MIGRATIONS.pop(7, None)

    report("场景版本闸门自检通过")


if __name__ == "__main__":
    main()
