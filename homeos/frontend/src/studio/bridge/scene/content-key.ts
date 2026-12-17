/** 场景内容指纹（`sceneContentKey`）。键**排序后再序列化**：上游直接 `JSON.stringify`，键顺序不同就会被判成「内容变了」，导致编辑端白刷一次整屏。 */
import { withoutModelRemarks } from '../../shared/model-remarks'

/** 键排序后的深拷贝：只用于生成内容指纹，不参与任何业务逻辑。 */
export function canonicalizeContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeContent)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalizeContent(record[key])]),
    )
  }
  return value
}

/** 两份场景的「内容」是否相同：预览作用域与历史对比都靠它。 */
export const sceneContentKey = (sceneContent: unknown) =>
  JSON.stringify(canonicalizeContent(withoutModelRemarks(sceneContent)))
