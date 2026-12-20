export function ensureLockParent(lockPath: string): void
export function withFileLock(lockPath: string, fn: () => void | Promise<void>): Promise<void>
export function pidAlive(pid: number): boolean
