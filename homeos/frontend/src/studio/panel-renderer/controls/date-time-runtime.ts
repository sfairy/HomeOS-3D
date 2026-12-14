export function formatLocalTime(config: any, date = new Date()) {
  const shouldShowSeconds = config.showSeconds === true,
    shouldUse12Hour = config.hour12 === true
  let hours = date.getHours(),
    suffix = ''
  shouldUse12Hour && ((suffix = hours >= 12 ? 'PM' : 'AM'), (hours %= 12), hours || (hours = 12))
  const timeParts = [String(hours).padStart(2, '0'), String(date.getMinutes()).padStart(2, '0')]
  return (
    shouldShowSeconds && timeParts.push(String(date.getSeconds()).padStart(2, '0')),
    {
      value: timeParts.join(':'),
      suffix: suffix,
    }
  )
}
export function formatLocalDate(options: any, referenceDate = new Date()) {
  const dateText =
    referenceDate.getFullYear() +
    '-' +
    String(referenceDate.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(referenceDate.getDate()).padStart(2, '0')
  return options.showWeekday === false ? dateText : dateText + ' 星期' + '日一二三四五六'[referenceDate.getDay()]
}

const CHINESE_LUNAR_DAYS = [
  '初一',
  '初二',
  '初三',
  '初四',
  '初五',
  '初六',
  '初七',
  '初八',
  '初九',
  '初十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
  '十六',
  '十七',
  '十八',
  '十九',
  '二十',
  '廿一',
  '廿二',
  '廿三',
  '廿四',
  '廿五',
  '廿六',
  '廿七',
  '廿八',
  '廿九',
  '三十',
]

/** 解析农历日：`Intl` 的 chinese calendar 会输出「初一」「廿三」这类中文数字。 */
function parseChineseLunarDay(dayText: unknown) {
  const normalizedDayText = String(dayText ?? '').trim()
  const dayNumber = Number(normalizedDayText)
  if (Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 30) return CHINESE_LUNAR_DAYS[dayNumber - 1]
  const normalizedName = /^[一二三四五六七八九十]$/.test(normalizedDayText)
    ? `初${normalizedDayText}`
    : normalizedDayText.replace(/^二十(?=[一二三四五六七八九]$)/, '廿')
  return CHINESE_LUNAR_DAYS.includes(normalizedName) ? normalizedName : ''
}

const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>()
let cachedDateTimeFormatterConstructor: typeof Intl.DateTimeFormat | undefined

export function cachedDateTimeFormatter(locale: string, options: any = {}) {
  cachedDateTimeFormatterConstructor !== Intl.DateTimeFormat &&
    (dateTimeFormatterCache.clear(), (cachedDateTimeFormatterConstructor = Intl.DateTimeFormat))
  const timeZone = options?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone,
    cacheKey = JSON.stringify([locale, options, timeZone])
  if (!dateTimeFormatterCache.has(cacheKey))
    dateTimeFormatterCache.set(cacheKey, new Intl.DateTimeFormat(locale, options))
  return dateTimeFormatterCache.get(cacheKey)!
}

/** 仅在页面可见时运行的秒表：弹窗/仪表盘切到后台时暂停，回来立刻刷新一次。 */
export function mountVisibleClock(
  onTick: () => void,
  intervalMs: number,
  visibilityDocument: any = document,
  timersWindow: any = window,
) {
  let timerId: any
  function refresh() {
    timerId !== undefined && timersWindow.clearInterval(timerId)
    timerId = undefined
    !(visibilityDocument.hidden || visibilityDocument.visibilityState === 'hidden') &&
      (onTick(), (timerId = timersWindow.setInterval(onTick, intervalMs)))
  }
  refresh()
  visibilityDocument.addEventListener?.('visibilitychange', refresh)
  return () => {
    timerId !== undefined && timersWindow.clearInterval(timerId)
    visibilityDocument.removeEventListener?.('visibilitychange', refresh)
  }
}

export interface ChineseCalendarParts {
  month: string
  dayName: string
  relatedYear?: string
  yearName?: string
}

export function chineseCalendarParts(targetDate: Date, options: any = {}): ChineseCalendarParts | null {
  try {
    const formatter = cachedDateTimeFormatter('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric',
      numberingSystem: 'latn',
      ...options,
    })
    if (formatter.resolvedOptions().calendar !== 'chinese') return null
    const parts = formatter.formatToParts(targetDate),
      findPart = (type: string) => parts.find((part) => part.type === type)?.value,
      month = findPart('month'),
      dayName = parseChineseLunarDay(findPart('day'))
    return month && dayName
      ? {
          month,
          dayName,
          relatedYear: findPart('relatedYear'),
          yearName: findPart('yearName'),
        }
      : null
  } catch {
    return null
  }
}

export function formatLunarDate(targetDate = new Date()) {
  const lunarParts = chineseCalendarParts(targetDate)
  return lunarParts ? `农历${lunarParts.month}${lunarParts.dayName}` : ''
}
