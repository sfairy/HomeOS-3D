import fs from 'node:fs'
import path from 'node:path'
import { repoRoot } from './glb-io.mjs'

/** 审计快照根目录（gitignored，仅历史产物沿用）。 */
const modelAuditDir = path.join(repoRoot, 'docs/model-audit')

/** 材质审计快照的位置。体积与契约同量级（契约 2.8MB / 快照 1.9MB），而且它是**确定性**生成物（`build:material-audit` 在内容未变时不会改时间戳），适合入库做 CI 比对。 */
export const materialAuditFile = path.join(repoRoot, 'homeos/frontend/scripts/models/specs/model-material-audit.json')

/** 旧位置：存在时仍可读（兼容本地已有快照的工作副本）。 */
export const legacyMaterialAuditFile = path.join(modelAuditDir, 'glb-material-audit.json')

/** 实际存在的审计快照路径：优先入库位置，其次旧位置；都没有返回 `null`。 */
export function resolveMaterialAuditFile() {
  for (const candidate of [materialAuditFile, legacyMaterialAuditFile]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/** 仓库相对路径，用于写进生成物做溯源（始终用 `/` 分隔）。 */
export function repoRelative(absolutePath) {
  return path.relative(repoRoot, absolutePath).split(path.sep).join('/')
}
