/** 邀请码的本地留存。 */

import { readStorageJson, removeStorage, writeStorageJson } from "@homeos/shared/utils/storage";
import { reportBestEffort } from "@store/core/utils/best-effort";

const STORAGE_KEY = "hb_invite_v1";

interface SavedInvite {
  code?: string;
  expires?: number;
}

/** 从 `?invite=` 捕获并留存，返回当前有效的邀请码。 */
export function readInvite(): string {
  const code = normalizeInvite(new URL(location.href).searchParams.get("invite"));
  if (code) {
    if (!writeStorageJson(STORAGE_KEY, { code, expires: Date.now() + 30 * 86400000 })) {
      reportBestEffort("邀请码本地留存（隐私模式或存储被禁）", "localStorage 不可用");
    }
    return code;
  }
  const saved = readStorageJson<SavedInvite | null>(STORAGE_KEY, null);
  if (saved?.expires && saved.expires > Date.now()) {
    const restored = normalizeInvite(saved.code);
    if (restored) return restored;
  }
  if (saved && !removeStorage(STORAGE_KEY)) {
    reportBestEffort("清除过期邀请码", "localStorage 不可用");
  }
  return "";
}

/** 邀请码归一：去空白、转大写、按**后端真实制式**校验。 */
function normalizeInvite(raw: string | null | undefined): string {
  const code = (raw || "").trim().toUpperCase();
  return /^[2-9A-HJ-NP-Z]{8}$/.test(code) ? code : "";
}

export function clearInvite() {
  if (!removeStorage(STORAGE_KEY)) {
    reportBestEffort("清除本地邀请码", "localStorage 不可用");
  }
}
