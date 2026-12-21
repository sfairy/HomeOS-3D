/** 预压缩 sidecar 共享契约：`precompress-static.mjs` 生成、`vite/build.ts` 与 `resource-version.ts` 复用。 */
export const SIDECAR_SUFFIXES = ['.br', '.gz']
export const MTIME_TOLERANCE_MS = 1
export const SIDECAR_PATTERN = /\.(br|gz)$/i
