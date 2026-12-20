export const BENIGN_PROXY_ERROR_CODES: Set<string>
export function isBenignProxyError(err: unknown): boolean
export function logBenignProxyOnce(err: unknown, hint?: string): void
