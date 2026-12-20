/** 安防页纯视图模型：事件日历网格、日期判定与门禁视频解析（不依赖 Vue）。 */
/** 安防页日历：纯日期网格 / 同一天判定（不依赖 Vue） */

type SecurityCalendarDay = {
  day: number
  isCurrentMonth: boolean
  date: Date
}

/**
 * 构造某月的日历天数网格：含上月末尾、本月全部、下月开头，只补齐最后一周。
 */
export function buildSecurityCalendarDays(year: number, month: number): SecurityCalendarDay[] {
  const firstWeekday = new Date(year, month, 1).getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const daysInPrevMonth = new Date(year, month, 0).getDate()
  const days: SecurityCalendarDay[] = []

  for (let offset = firstWeekday - 1; offset >= 0; offset--) {
    const day = daysInPrevMonth - offset
    days.push({
      day,
      isCurrentMonth: false,
      date: new Date(year, month - 1, day),
    })
  }
  for (let day = 1; day <= daysInMonth; day++) {
    days.push({ day, isCurrentMonth: true, date: new Date(year, month, day) })
  }
  const remaining = (7 - (days.length % 7)) % 7
  for (let day = 1; day <= remaining; day++) {
    days.push({
      day,
      isCurrentMonth: false,
      date: new Date(year, month + 1, day),
    })
  }
  return days
}

/** 判断两个日期是否同一天（缺任一参数视为 false）。 */
export function isSameCalendarDay(left: Date | null | undefined, right: Date | null | undefined): boolean {
  return Boolean(
    left &&
      right &&
      left.getFullYear() === right.getFullYear() &&
      left.getMonth() === right.getMonth() &&
      left.getDate() === right.getDate(),
  )
}

/* 原 security-view-events.internals.ts 的实现 */
/** 安防页门禁事件：视频 URL / hero 色调等纯辅助 */

export type SecurityDoorEvent = {
  date?: string
  video?: string
  clip?: string
  mp4?: string
  recording?: string
  thumbnail?: string
  [key: string]: unknown
}

/** 从门禁事件解析可播放视频地址（优先 video，依次 clip/mp4/recording）。 */
export function resolveSecurityEventVideo(event: SecurityDoorEvent | undefined): string {
  if (!event) return ''
  return event.video || event.clip || event.mp4 || event.recording || ''
}

/** 安防总览 hero 色调：未布防 muted，有告警 red，否则 amber。 */
