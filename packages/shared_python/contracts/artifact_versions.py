"""产物版本号的生成物 —— 不要手改。

真源：``ops/contracts/artifact-versions.json``
生成：``node ops/scripts/sync/sync-artifact-versions.mjs``（``--check`` 用于门禁）

这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单）；前端同一份生成结果见
``packages/shared/src/infra/contracts/artifact-versions.ts``。
"""

from __future__ import annotations

DASHBOARD_SCHEMA_VERSION = 8
SCENE_SCHEMA_VERSION = 2
EXPORT_MANIFEST_SCHEMA_VERSION = 3
PANEL_DOCUMENT_SCHEMA_VERSION = 1

ARTIFACT_VERSIONS: dict[str, int] = {
    "dashboard": DASHBOARD_SCHEMA_VERSION,
    "scene": SCENE_SCHEMA_VERSION,
    "exportManifest": EXPORT_MANIFEST_SCHEMA_VERSION,
    "panelDocument": PANEL_DOCUMENT_SCHEMA_VERSION,
}

__all__ = [
    "ARTIFACT_VERSIONS",
    "DASHBOARD_SCHEMA_VERSION",
    "EXPORT_MANIFEST_SCHEMA_VERSION",
    "PANEL_DOCUMENT_SCHEMA_VERSION",
    "SCENE_SCHEMA_VERSION",
]
