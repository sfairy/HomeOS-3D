/** 邀请码的本地留存。 */

import { reportBestEffort } from "@store/shared/best-effort";

const STORAGE_KEY = "hb_invite_v1";

interface SavedInvite {
  code?: string;
  expires?: number;
}

/** 从 `?invite=` 捕获并留存，返回当前有效的邀请码。 */
export function readInvite(): string {
  try {
    const code = normalizeInvite(new URL(location.href).searchParams.get("invite"));
    if (code) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, expires: Date.now() + 30 * 86400000 }));
      return code;
    }
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as SavedInvite | null;
    if (saved?.expires && saved.expires > Date.now()) {
      const restored = normalizeInvite(saved.code);
      if (restored) return restored;
    }
    if (saved) localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    // 隐私模式 / 存储被禁时 localStorage 会抛：丢掉邀请码是可接受的降级
    //（没邀请码也能正常下单，只是拿不到返利），但要留痕。
    reportBestEffort("邀请码本地留存（隐私模式或存储被禁）", error);
  }
  return "";
}

/**
 * 邀请码归一：去空白、转大写、按**后端真实制式**校验。
 *
 * 后端 `core/text.py` 的 `REFERRAL_CODE_RE` 是 `^[2-9A-HJ-NP-Z]{8}$`（8 位，排除
 * 0/1/I/O 这些易混字符），与 `core/ids.py#new_referral_code` 生成时用的字母表一致。
 * 这里曾经只认 `^[0-9]{6}$`（6 位纯数字），于是**所有分享出去的邀请链接都被静默丢弃**。
 */
function normalizeInvite(raw: string | null | undefined): string {
  const code = (raw || "").trim().toUpperCase();
  return /^[2-9A-HJ-NP-Z]{8}$/.test(code) ? code : "";
}

export function clearInvite() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    reportBestEffort("清除本地邀请码", error);
  }
}
