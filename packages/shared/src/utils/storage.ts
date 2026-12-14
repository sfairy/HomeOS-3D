/** 浏览器 localStorage 安全读写：隐私模式 / 禁用存储 / 配额满时返回失败值，不抛错。 */
export function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): boolean {
  try {
    if (!globalThis.localStorage) return false
    globalThis.localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorage(key: string): boolean {
  try {
    if (!globalThis.localStorage) return false
    globalThis.localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export function readStorageJson<T>(key: string, fallback: T): T {
  const raw = readStorage(key)
  if (raw == null || raw === '') return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeStorageJson(key: string, value: unknown): boolean {
  try {
    return writeStorage(key, JSON.stringify(value))
  } catch {
    return false
  }
}
