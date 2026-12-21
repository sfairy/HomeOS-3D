/** 商店前后台统一的时间展示：后端统一存 naive UTC，缺时区后缀时按 UTC 补 `Z`。 */

export function parseUtc(value: unknown): Date | null {
  if (!value) return null;
  const text = String(value).trim().replace(" ", "T");
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`;
  const parsed = new Date(zoned);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
const DATE_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN");

export function formatDate(value: unknown): string {
  const date = parseUtc(value);
  return date === null ? "—" : DATE_FORMAT.format(date);
}

export function formatDateTime(value: unknown): string {
  const date = parseUtc(value);
  return date === null ? "—" : DATE_TIME_FORMAT.format(date);
}
