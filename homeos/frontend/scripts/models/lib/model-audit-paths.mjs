import path from 'node:path'
import { repoRoot } from './glb-io.mjs'

/** 审计快照根目录（gitignored）。 */
export const modelAuditDir = path.join(repoRoot, 'docs/model-audit')

/** 材质审计输出（历史产物，现由外部流程生成）；`build-slot-contracts.mjs` 的唯一外部输入。 */
export const materialAuditFile = path.join(modelAuditDir, 'glb-material-audit.json')

/** 仓库相对路径，用于写进生成物做溯源（始终用 `/` 分隔）。 */
export function repoRelative(absolutePath) {
  return path.relative(repoRoot, absolutePath).split(path.sep).join('/')
}
