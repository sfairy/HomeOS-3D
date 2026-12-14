/** 导出打包辅助（上游 `studio-export-package.js`）：分层导出与安全文件名校验。 */
export const EXPORT_LAYERS = Object.freeze(['scene', 'lights', 'base', 'overlay'] as const)
export const MAX_EXPORT_JSON_BYTES = 64 * 1024 * 1024
// biome-ignore lint/suspicious/noControlCharactersInRegex: 导出文件夹名校验需要拒绝控制字符
const INVALID_NAME = /[<>:"/\\|?*\u0000-\u001f]/u

export function validateExportFolderName(name: string): string {
  const trimmed = String(name || '').trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.startsWith('.') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith(' ')
  )
    throw new Error('导出文件夹名称无效。')
  if (INVALID_NAME.test(trimmed) || new TextEncoder().encode(trimmed).length > 180)
    throw new Error('文件夹名不能包含路径符号、控制字符或系统保留符号。')
  return trimmed
}

export function detectDuplicateExportNames(names: string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return [...duplicates]
}

export function exportJsonSizeValid(value: unknown): boolean {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= MAX_EXPORT_JSON_BYTES
  } catch {
    return false
  }
}

export function exportLayerManifest(layers: Record<string, unknown>) {
  return EXPORT_LAYERS.filter((layer) => layers[layer] !== undefined).map((layer) => ({
    layer,
    payload: layers[layer],
  }))
}
