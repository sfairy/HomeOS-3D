/**
 * 离线万年历（上游 `static/renderer/time-calendar.js`）。
 *
 * 三块能力：
 * 1. **农历**：`Intl.DateTimeFormat('zh-CN-u-ca-chinese')`（浏览器 ICU 自带，离线）；
 * 2. **节气**：VSOP87 简化太阳黄经 + 逐年 ΔT 多项式（1900–2100），不依赖网络；
 * 3. **节日**：公历固定日 + 农历固定日（春节/元宵/端午/七夕/中秋/重阳/腊八，除夕单独处理）。
 *
 * 为什么自己算节气而不是查表：表要么覆盖不全、要么一年 24 条 × 200 年就是 4800 条常量；
 * 这段算法只有几十行，误差在分钟级，足以支撑「今天是清明」这种展示。
 *
 * 弹窗沿用运行时 dialog 的样式类（`hb-entity-details-dialog`），因此主题、缩放、
 * 点击遮罩关闭都与其它弹窗一致。
 */

const DAY_MS = 86_400_000
const WEEKDAYS = '一二三四五六日'
const ZODIAC = '鼠牛虎兔龙蛇马羊猴鸡狗猪'
const EARTHLY_BRANCHES = '子丑寅卯辰巳午未申酉戌亥'
const HEAVENLY_STEMS = '甲乙丙丁戊己庚辛壬癸'
const SOLAR_TERMS = [
  '小寒',
  '大寒',
  '立春',
  '雨水',
  '惊蛰',
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至',
]
const SOLAR_FESTIVALS: Record<string, string> = {
  '1-1': '元旦',
  '2-14': '情人节',
  '3-8': '妇女节',
  '5-1': '劳动节',
  '6-1': '儿童节',
  '9-10': '教师节',
  '10-1': '国庆节',
  '12-25': '圣诞节',
}
const LUNAR_FESTIVALS: Record<string, string> = {
  正月初一: '春节',
  正月十五: '元宵节',
  五月初五: '端午节',
  七月初七: '七夕',
  八月十五: '中秋节',
  九月初九: '重阳节',
  腊月初八: '腊八节',
}

/** 太阳黄经周期项（VSOP87 截断：只保留对黄经影响最大的项）。 */
const EARTH_LONGITUDE_TERMS: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
  [
    [175347045.673e-3, 0, 0],
    [3341656.456e-3, 4.6692568, 6283.07584999],
    [34894.275, 4.62610242, 12566.15169998],
    [3417.571, 2.8288658, 3.52311835],
    [3497.056, 2.74411801, 5753.3848849],
    [3135.896, 3.62767042, 77713.77146812],
    [2676.218, 4.41808351, 7860.41939244],
    [2342.687, 6.13516238, 3930.20969622],
    [1273.166, 2.03709656, 529.69096509],
    [1324.292, 0.74246356, 11506.76976979],
  ],
  [
    [628331966.747e-3, 0, 0],
    [206058.863, 2.67823456, 6283.07584999],
    [4303.43, 2.6351265, 12566.15169998],
    [425.264, 1.59046981, 3.52311835],
  ],
  [
    [52918.87, 0, 0],
    [8719.837, 1.07209665, 6283.07584999],
  ],
]
const RAD = Math.PI / 180
const J2000 = Date.UTC(2000, 0, 1, 12)

function positiveModulo(value: number, base: number): number {
  return ((value % base) + base) % base
}

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  return date
}

function dateKey(date: Date): string {
  return date.toISOString().split('T', 1)[0]
}

/** 太阳黄经（度），输入为儒略千年数。 */
function sunLongitude(julianMillennia: number): number {
  const millennia = julianMillennia
  const centuries = millennia * 10
  let longitude = 0
  for (let series = 0; series < EARTH_LONGITUDE_TERMS.length; series += 1) {
    let sum = 0
    for (const [amplitude, phase, frequency] of EARTH_LONGITUDE_TERMS[series]) {
      sum += amplitude * Math.cos(phase + frequency * millennia)
    }
    longitude += millennia ** series * sum
  }
  const l = longitude * 1e-8
  const sunMeanLongitude = (280.4665 + 36000.7698 * centuries) * RAD
  const moonMeanLongitude = (218.3165 + 481267.8813 * centuries) * RAD
  const ascendingNode = (125.04452 - 1934.136261 * centuries) * RAD
  const eccentricity = (357.5291 + 35999.0503 * centuries) * RAD
  const eccentricityFactor = 1.00014 - 0.01671 * Math.cos(eccentricity) - 0.00014 * Math.cos(2 * eccentricity)
  const nutation =
    -17.2 * Math.sin(ascendingNode) -
    1.32 * Math.sin(2 * sunMeanLongitude) -
    0.23 * Math.sin(2 * moonMeanLongitude) +
    0.21 * Math.sin(2 * ascendingNode)
  return l + 180 + (nutation - 0.09033 - 20.4898 / eccentricityFactor) / 3600
}

const DELTA_T_COEFFICIENTS: ReadonlyArray<readonly [number, number, ReadonlyArray<number>]> = [
  [1920, 1900, [-2.79, 1.494119, -0.0598939, 0.0061966, -0.000197]],
  [1941, 1920, [21.2, 0.84493, -0.0761, 0.0020936]],
  [1961, 1950, [29.07, 0.407, -1 / 233, 1 / 2547]],
  [1986, 1975, [45.45, 1.067, -1 / 260, -1 / 718]],
  [2005, 2000, [63.86, 0.3345, -0.060374, 0.0017275, 0.000651814, 0.00002373599]],
  [2050, 2000, [62.92, 0.32217, 0.005589]],
]

/** ΔT（秒）：地球自转与均匀时标的累计差，决定节气落在哪一天。 */
function deltaSeconds(year: number): number {
  const entry = DELTA_T_COEFFICIENTS.find(([limit]) => year < limit)
  if (entry) {
    const [, base, coefficients] = entry
    return coefficients.reduceRight((sum, coefficient) => sum * (year - base) + coefficient, 0)
  }
  return -20 + 32 * ((year - 1820) / 100) ** 2 - 0.5628 * (2150 - year)
}

/** 某年 24 节气的日期（`'YYYY-MM-DD' → 节气名`）。超出 1900–2100 返回空表。 */
export function calendarSolarTerms(year: number): Map<string, string> {
  const terms = new Map<string, string>()
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return terms
  const daysPerJulianMillennia = (Date.UTC(year, 0, 5) - J2000) / DAY_MS
  SOLAR_TERMS.forEach((term, index) => {
    const targetLongitude = 285 + index * 15
    let days = daysPerJulianMillennia + (index * 365.2422) / 24
    for (let iteration = 0; iteration < 5; iteration += 1) {
      days -= (positiveModulo(sunLongitude(days) - targetLongitude + 180, 360) - 180) / 0.985647
    }
    const date = new Date(J2000 + days * DAY_MS + (28800 - deltaSeconds(year + (index + 0.5) / 24)) * 1000)
    terms.set(dateKey(date), term)
  })
  return terms
}

export interface CalendarLunarParts {
  month: string
  dayName: string
  yearName: string
  zodiac: string
  relatedYear: number | null
}

/** 农历分解（月份名里的「十一月/十二月」按民俗改为「冬月/腊月」）。 */
export function chineseCalendarParts(date: Date): CalendarLunarParts | null {
  try {
    const formatter = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      numberingSystem: 'latn',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    })
    const parts = formatter.formatToParts(date)
    const find = (type: string) => parts.find((part) => part.type === type)?.value || ''
    const relatedYearRaw = Number(find('relatedYear'))
    const relatedYear = Number.isInteger(relatedYearRaw) ? relatedYearRaw : null
    const sexagenaryYear = relatedYear === null ? null : relatedYear - 1984
    const yearName =
      sexagenaryYear === null
        ? ''
        : HEAVENLY_STEMS[positiveModulo(sexagenaryYear, 10)] + EARTHLY_BRANCHES[positiveModulo(sexagenaryYear, 12)]
    const branchIndex = EARTHLY_BRANCHES.indexOf(yearName[1] || ' ')
    return {
      month: find('month').replace('十一月', '冬月').replace('十二月', '腊月'),
      dayName: find('day'),
      yearName,
      zodiac: ZODIAC[branchIndex] || '',
      relatedYear,
    }
  } catch {
    return null
  }
}

function addMonths(date: Date, months: number): Date {
  const first = utcDate(date.getUTCFullYear(), date.getUTCMonth() + months, 1)
  const lastDay = utcDate(first.getUTCFullYear(), first.getUTCMonth() + 1, 0).getUTCDate()
  first.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return first
}

function relativeDays(date: Date, today: Date): string {
  const diff = (date.getTime() - today.getTime()) / DAY_MS
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  return `${Math.abs(diff)} 天${diff < 0 ? '前' : '后'}`
}

export interface TimeCalendarOptions {
  sceneStyle?: string
  document?: Document
  now?: () => Date
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval }
}

export interface TimeCalendarHandle {
  dialog: HTMLDialogElement
  dispose: () => void
}

/**
 * 创建并打开万年历弹窗。
 *
 * 点击日期只更新底部详情，不触发任何外部动作 —— 这是「查看」而不是「选择日期」。
 */
export function createTimeCalendar({
  sceneStyle = 'default',
  document: doc = globalThis.document,
  now = () => new Date(),
  timers = globalThis as unknown as { setInterval: typeof setInterval; clearInterval: typeof clearInterval },
}: TimeCalendarOptions = {}): TimeCalendarHandle {
  const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  const dialog = create('dialog', 'hb-entity-details-dialog calendar-details')
  dialog.dataset.calendarTheme = sceneStyle
  dialog.setAttribute('aria-label', '万年历')
  const card = create('div', 'hb-calendar-card')
  const header = create('header', 'hb-calendar-header')
  const heading = create('div', 'hb-calendar-heading')
  const monthLabel = create('strong', 'hb-calendar-month')
  const yearLabel = create('span', 'hb-calendar-year')
  heading.append(monthLabel, yearLabel)
  const navigation = create('div', 'hb-calendar-navigation')
  navigation.setAttribute('role', 'group')
  navigation.setAttribute('aria-label', '切换年月')
  const moves: Array<[string, number]> = [
    ['上一年', -12],
    ['上一月', -1],
    ['今天', 0],
    ['下一月', 1],
    ['下一年', 12],
  ]
  for (const [label, offset] of moves) {
    const item = create('button', 'hb-calendar-nav-button', label)
    item.type = 'button'
    item.dataset.calendarMove = String(offset)
    navigation.append(item)
  }
  const closeButton = create('button', 'hb-calendar-close', '关闭')
  closeButton.type = 'button'
  closeButton.setAttribute('aria-label', '关闭万年历')
  closeButton.addEventListener('click', () => dialog.close())
  header.append(heading, navigation, closeButton)
  const weekdays = create('div', 'hb-calendar-weekdays')
  for (const [index, label] of [...WEEKDAYS].entries()) {
    weekdays.append(create('span', index >= 5 ? 'hb-calendar-weekend' : '', `周${label}`))
  }
  const days = create('div', 'hb-calendar-days')
  days.setAttribute('role', 'group')
  days.setAttribute('aria-label', '选择日期')
  const cells = Array.from({ length: 42 }, () => {
    const cell = create('button', 'hb-calendar-day')
    cell.type = 'button'
    const number = create('span', 'hb-calendar-day-number')
    const caption = create('span', 'hb-calendar-day-caption')
    cell.append(number, caption)
    days.append(cell)
    return { cell, number, caption }
  })
  const footer = create('footer', 'hb-calendar-details')
  const dateDetail = create('strong', 'hb-calendar-date-detail')
  const relativeDetail = create('span', 'hb-calendar-relative')
  const lunarDetail = create('span', 'hb-calendar-lunar-detail')
  const badges = create('span', 'hb-calendar-badges')
  footer.append(dateDetail, relativeDetail, lunarDetail, badges)
  card.append(header, weekdays, days, footer)
  dialog.append(card)

  const today = utcDate(now().getFullYear(), now().getMonth(), now().getDate())
  let focusDate = today
  const lunarCache = new Map<number, CalendarLunarParts | null>()
  const termCache = new Map<number, Map<string, string>>()

  const lunarOf = (date: Date) => {
    const key = date.valueOf()
    if (!lunarCache.has(key)) lunarCache.set(key, chineseCalendarParts(date))
    return lunarCache.get(key) ?? null
  }
  const termsOf = (year: number) => {
    if (!termCache.has(year)) termCache.set(year, calendarSolarTerms(year))
    return termCache.get(year)!
  }
  const labelsOf = (date: Date) => {
    const lunar = lunarOf(date)
    const nextDay = lunarOf(new Date(date.valueOf() + DAY_MS))
    const lunarFestival =
      nextDay?.month === '正月' && nextDay?.dayName === '初一'
        ? '除夕'
        : LUNAR_FESTIVALS[`${lunar?.month}${lunar?.dayName}`]
    const solarFestival = SOLAR_FESTIVALS[`${date.getUTCMonth() + 1}-${date.getUTCDate()}`]
    const term = termsOf(date.getUTCFullYear()).get(dateKey(date))
    const labels = [lunarFestival, solarFestival, term].filter(Boolean) as string[]
    return { lunar, labels, caption: labels[0] || (lunar?.dayName === '初一' ? lunar.month : lunar?.dayName) || '' }
  }

  function render(focus = false): void {
    if (lunarCache.size > 500) lunarCache.clear()
    if (termCache.size > 12) termCache.clear()
    const year = focusDate.getUTCFullYear()
    const month = focusDate.getUTCMonth()
    const firstDay = utcDate(year, month, 1)
    const gridStart = firstDay.valueOf() - positiveModulo(firstDay.getUTCDay() - 1, 7) * DAY_MS
    monthLabel.textContent = `${year} 年 ${month + 1} 月`
    let focusCellIndex = -1
    cells.forEach(({ cell, number, caption }, index) => {
      const timestamp = gridStart + index * DAY_MS
      const date = new Date(timestamp)
      const info = labelsOf(date)
      cell.dataset.calendarDate = dateKey(date)
      const isToday = timestamp === today.valueOf()
      const isFocus = timestamp === focusDate.valueOf()
      cell.className = [
        'hb-calendar-day',
        date.getUTCMonth() !== month && 'is-adjacent',
        index % 7 >= 5 && 'hb-calendar-weekend',
        isToday && 'is-today',
        info.labels.length && 'is-marked',
      ]
        .filter(Boolean)
        .join(' ')
      cell.setAttribute('aria-pressed', String(isFocus))
      isToday ? cell.setAttribute('aria-current', 'date') : cell.removeAttribute('aria-current')
      cell.setAttribute('aria-label', [dateKey(date), info.caption, isToday && '今天'].filter(Boolean).join(' '))
      number.textContent = String(date.getUTCDate())
      caption.textContent = info.caption
      if (isFocus) focusCellIndex = index
    })
    const { lunar, labels } = labelsOf(focusDate)
    yearLabel.textContent = [lunar?.yearName && `${lunar.yearName}年`, lunar?.zodiac && `${lunar.zodiac}年`]
      .filter(Boolean)
      .join(' · ')
    dateDetail.textContent = `${year} 年 ${month + 1} 月 ${focusDate.getUTCDate()} 日 星期${
      '日一二三四五六'[focusDate.getUTCDay()]
    }`
    relativeDetail.textContent = relativeDays(focusDate, today)
    lunarDetail.textContent = lunar
      ? [lunar.yearName && `${lunar.yearName}年`, lunar.zodiac && `${lunar.zodiac}年`, `${lunar.month}${lunar.dayName}`]
          .filter(Boolean)
          .join(' · ')
      : ''
    badges.replaceChildren(...labels.map((label) => create('span', 'hb-calendar-badge', label)))
    if (focus) cells[focusCellIndex]?.cell.focus({ preventScroll: true })
  }

  /**
   * 最近一次交互是鼠标/触屏还是键盘。
   *
   * 指针点击后浏览器会把焦点留在被点的按钮上，屏幕上多一圈「残留焦点框」；
   * 键盘导航必须保留焦点提示。这里只记录来源，由 `onClick` 决定要不要 `blur()`。
   */
  let lastActivation: 'pointer' | 'keyboard' = 'keyboard'
  const onPointerDown = () => {
    lastActivation = 'pointer'
  }
  const onKeyDown = () => {
    lastActivation = 'keyboard'
  }
  card.addEventListener('pointerdown', onPointerDown, { passive: true })
  card.addEventListener('keydown', onKeyDown)

  const onClick = (event: MouseEvent) => {
    event.stopPropagation()
    const target = event.target as Element | null
    const day = target?.closest('[data-calendar-date]') as HTMLElement | null
    const move = target?.closest('[data-calendar-move]') as HTMLButtonElement | null
    if (day?.dataset.calendarDate) {
      focusDate = new Date(day.dataset.calendarDate)
      render(true)
      // 指针点击不保留焦点框；键盘操作保留（`:focus-visible` 仍生效）。
      lastActivation === 'pointer' && day.blur()
      return
    }
    if (move && !move.disabled) {
      const offset = Number(move.dataset.calendarMove)
      focusDate = offset ? addMonths(focusDate, offset) : today
      render(!offset)
      lastActivation === 'pointer' && move.blur()
    }
  }
  card.addEventListener('click', onClick)
  render()

  const ticker = timers.setInterval(() => {
    const current = utcDate(now().getFullYear(), now().getMonth(), now().getDate())
    if (current.valueOf() !== today.valueOf()) {
      focusDate = current
      render()
    }
  }, 60_000)

  return {
    dialog,
    dispose() {
      timers.clearInterval(ticker)
      card.removeEventListener('click', onClick)
      card.removeEventListener('pointerdown', onPointerDown)
      card.removeEventListener('keydown', onKeyDown)
      lunarCache.clear()
      termCache.clear()
      dialog.remove()
    },
  }
}
