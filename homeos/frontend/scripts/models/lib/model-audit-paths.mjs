import path from 'node:path'
import { repoRoot } from './glb-io.mjs'

/** 材质审计快照的位置。体积与契约同量级（契约 2.8MB / 快照 1.9MB），而且它是**确定性**生成物（`build:material-audit` 在内容未变时不会改时间戳），适合入库做 CI 比对。 */
export const materialAuditFile = path.join(repoRoot, 'homeos/frontend/scripts/models/specs/model-material-audit.json')

/** 仓库相对路径，用于写进生成物做溯源（始终用 `/` 分隔）。 */
export function repoRelative(absolutePath) {
  return path.relative(repoRoot, absolutePath).split(path.sep).join('/')
}
