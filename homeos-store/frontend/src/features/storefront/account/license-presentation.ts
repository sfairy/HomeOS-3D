import type { StoreLicense, StoreOrder } from "@store/shared/store-types";

export function activationCode(item: StoreLicense): string {
  return String(item.activationCode || item.codeHint || "");
}

export function isExpired(item: StoreLicense, nowMs: number = Date.now()): boolean {
  return Boolean(item.accessExpiresAt) && new Date(String(item.accessExpiresAt)).getTime() <= nowMs;
}

export function stateVariant(item: StoreLicense, nowMs: number = Date.now()): "danger" | "warning" | "success" {
  if (!item.active) return "danger";
  return isExpired(item, nowMs) ? "warning" : "success";
}

export function stateText(item: StoreLicense, nowMs: number = Date.now()): string {
  if (!item.active) return "已停用";
  return isExpired(item, nowMs) ? "已到期" : "有效";
}

export function licenseTitle(item: StoreLicense, index: number, total: number): string {
  return item.userLabel || `主授权 #${total - index}`;
}

const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });

function formatDate(value: unknown): string {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? "—" : DATE_FORMAT.format(date);
}

export function licensePeriod(item: StoreLicense): string {
  if (!item.accessExpiresAt) return item.validityDays ? `${item.validityDays} 天` : "永久授权";
  const start = item.accessStartedAt ? formatDate(item.accessStartedAt) : "发卡日";
  const end = formatDate(item.accessExpiresAt);
  return `${start} 至 ${end}`;
}

export function entitlementStatus(item: Record<string, unknown>, nowMs: number = Date.now()): string {
  const expired = Boolean(item.expiresAt) && new Date(String(item.expiresAt)).getTime() <= nowMs;
  if (!item.active) return "已停用";
  return expired ? "已到期" : "有效";
}

export function entitlementTarget(item: Record<string, unknown>, licenses: StoreLicense[]): string {
  const target = licenses.find((license) => license.activationCodeId === item.licenseId);
  return target ? `${target.userLabel || target.productName} · 激活码尾号 ${target.codeHint}` : "原主授权";
}

export function orderStatusLabel(item: StoreOrder): string {
  if (item.status === "paid" && item.fulfillmentMode === "manual") return "待人工发卡";
  return item.statusLabel || item.status || "";
}

function policyDeadlineMs(policy: NonNullable<StoreLicense["deviceReleasePolicy"]>): number | null {
  if (policy.nextAllowedAt != null && policy.nextAllowedAt !== "") {
    const parsed =
      typeof policy.nextAllowedAt === "number" ? policy.nextAllowedAt : Date.parse(String(policy.nextAllowedAt));
    if (Number.isFinite(parsed)) return parsed;
  }
  if (policy.lastReleasedAt && policy.cooldownSeconds) {
    const start = Date.parse(String(policy.lastReleasedAt));
    if (Number.isFinite(start)) return start + Number(policy.cooldownSeconds) * 1000;
  }
  return null;
}

export function releaseRemaining(item: StoreLicense | null, nowMs: number = Date.now()): number {
  if (!item?.deviceReleasePolicy) return 0;
  const policy = item.deviceReleasePolicy;
  const deadline = policyDeadlineMs(policy);
  if (deadline != null) {
    return Math.max(0, Math.ceil((deadline - nowMs) / 1000));
  }
  return Math.max(0, Math.floor(Number(policy.remainingSeconds) || 0));
}

export function formatReleaseWait(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours} 时 ${minutes} 分 ${seconds} 秒`;
}
