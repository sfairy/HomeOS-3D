/**
 * 产物版本号的生成物 —— 不要手改。
 *
 * 真源：ops/contracts/artifact-versions.json
 * 生成：node ops/scripts/sync/sync-artifact-versions.mjs（--check 用于门禁）
 *
 * 这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单），改动必须同时通过
 * 后端 shared_python/contracts/artifact_versions.py 的同一份生成结果与版本闸门校验。
 */
export const DASHBOARD_SCHEMA_VERSION = 8
export const SCENE_SCHEMA_VERSION = 2
export const EXPORT_MANIFEST_SCHEMA_VERSION = 3
export const PANEL_DOCUMENT_SCHEMA_VERSION = 1

/** 某产物当前版本；后端闸门用同一组值判断「受支持区间」。 */
export const ARTIFACT_VERSIONS = {
  dashboard: DASHBOARD_SCHEMA_VERSION,
  scene: SCENE_SCHEMA_VERSION,
  exportManifest: EXPORT_MANIFEST_SCHEMA_VERSION,
  panelDocument: PANEL_DOCUMENT_SCHEMA_VERSION,
} as const
