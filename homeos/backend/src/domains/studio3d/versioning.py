"""仪表盘 / 户型场景的版本闸门。

背景：``_schema_version()`` 此前把客户端上报的任意整数直接落库 —— 旧客户端可以把
``1`` 写进默认 ``8`` 的库，后端既不校验范围也不迁移。表现是「同一个项目在两次保存后
``schemaVersion`` 抖动」，而下游按版本分支的逻辑（例如清理/补全）会拿到互相矛盾的前提。

约定：
- **只接受明确支持的版本**；高于当前版本直接拒绝（新客户端写旧后端 = 数据会被旧代码写坏）；
- 低于当前版本**必须经迁移链**，不允许静默原样写入；
- 非整数（``None`` / 字符串 / ``bool``）一律回落到快照或默认值，与旧行为一致。

当前没有低于 8 的存量版本需要迁移，所以迁移表为空；新增版本时在这里登记一对一迁移函数，
形态对齐 ``homeos_shared.schema_migrate``：逐版本增量、失败即拒绝，不做 down migration。
"""

from __future__ import annotations

from collections.abc import Callable

from homeos_shared.artifact_versions import DASHBOARD_SCHEMA_VERSION

from ...platform.core.http.errors import bad_request

#: 当前写入的版本（由 ``homeos_shared.artifact_versions`` 生成物提供，与前端同一真源）。
CURRENT_VERSION = DASHBOARD_SCHEMA_VERSION

#: 兼容读取的最低版本。低于它的文档必须迁移或拒绝。
#: 当前没有存量旧版本，因此与当前版本相同；新增版本时把它留在旧值并补迁移函数。
MIN_SUPPORTED_VERSION = CURRENT_VERSION

#: 版本 → 迁移函数（把 v 升到 v+1）。当前无存量旧版本，表为空。
MIGRATIONS: dict[int, Callable[[dict], dict]] = {}


class UnsupportedSceneVersion(ValueError):
    """场景版本不受支持（过高，或过低且没有迁移链）。"""


def ensure_supported(version: int) -> int:
    """校验并返回可用版本；不受支持时抛 :class:`UnsupportedSceneVersion`。"""
    if version > CURRENT_VERSION:
        raise UnsupportedSceneVersion(f"场景版本 {version} 高于本机支持的 {CURRENT_VERSION}，请升级后再打开。")
    if version < MIN_SUPPORTED_VERSION:
        raise UnsupportedSceneVersion(f"场景版本 {version} 过旧，本机已不再支持。")
    return version


def migrate_scene(scene: dict, version: int) -> dict:
    """把场景按迁移链逐级升到 ``CURRENT_VERSION``。

    迁移函数只做**结构**变换（改名 / 重排 / 补默认值），不做业务计算；
    任何一步失败都向上抛，绝不返回半迁移的结果。
    """
    current = version
    migrated = scene
    while current < CURRENT_VERSION:
        step = MIGRATIONS.get(current)
        if step is None:
            raise UnsupportedSceneVersion(f"缺少 v{current} → v{current + 1} 的迁移实现。")
        migrated = step(migrated)
        current += 1
    return migrated


def resolve_scene_version(scene: dict, fallback: int) -> int:
    """从请求体解析版本号：非法值回落 ``fallback``，受支持的低版本先迁移。

    返回的版本号可直接写入 ``schema_version`` 列。``fallback`` 由调用方给出
    （快照里的版本，或默认版本），保证「没带版本的请求」沿用旧口径。
    """
    raw = scene.get("schemaVersion")
    if not isinstance(raw, int) or isinstance(raw, bool):
        return ensure_supported(fallback)
    if not MIN_SUPPORTED_VERSION <= raw <= CURRENT_VERSION:
        bad_request(f"场景版本 {raw} 不在本机支持范围（{MIN_SUPPORTED_VERSION}–{CURRENT_VERSION}）。")
    return raw
