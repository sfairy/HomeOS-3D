/**
 * 离线万年历（上游 `static/renderer/time-calendar.js`）。
 *
 * 三块能力：
 * 1. **农历**：`Intl.DateTimeFormat('zh-CN-u-ca-chinese')`（浏览器 ICU 自带，离线）；
 * 2. **节气**：VSOP87 简化太阳黄经 + 逐年 ΔT 多项式（1900–2100），不依赖网络；
 * 3. **节日**：公历固定日 + 农历固定日（春节/元宵/端午/七夕/中秋/重阳/腊八，除夕单独处理）。
 *
 * 弹窗沿用运行时 dialog 的样式类（`hb-entity-details-dialog calendar-details`），
 * 主题、缩放、点击遮罩关闭、Esc 与焦点归还都由渲染器弹窗生命周期统一处理。
 */

import { componentCalendarEnabled } from '../../shared/action-rules'
import { chineseCalendarParts, mountVisibleClock } from './date-time-runtime'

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
/** 少数年份新旧历换算会让节气算到相邻一天，按上游表钉死。 */
const SOLAR_TERM_DATE_CORRECTIONS: Record<string, string> = {
  '1917-12-08': '1917-12-07',
  '1979-01-20': '1979-01-21',
}

/** 给开启 `calendarEnabled` 的时间/日期控件补一个点击弹窗动作；已有 tap 动作则不覆盖。 */
export function timeCalendarActionComponent(timeCalendarComponent: any) {
  return !componentCalendarEnabled(timeCalendarComponent) || Object.hasOwn(timeCalendarComponent.actions || {}, 'tap')
    ? timeCalendarComponent
    : {
        ...timeCalendarComponent,
        actions: {
          ...(timeCalendarComponent.actions || {}),
          tap: { type: 'more-info', data: { popupSource: 'current' } },
        },
      }
}

/** 太阳黄经周期项（VSOP87 截断：只保留对黄经影响最大的项）。 */
const EARTH_LONGITUDE_TERMS: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
  [
    [175347045.673, 0, 0],
    [3341656.456, 4.6692568, 6283.07584999],
    [34894.275, 4.62610242, 12566.15169998],
    [3417.571, 2.8288658, 3.52311835],
    [3497.056, 2.74411801, 5753.3848849],
    [3135.896, 3.62767042, 77713.77146812],
    [2676.218, 4.41808351, 7860.41939244],
    [2342.687, 6.13516238, 3930.20969622],
    [1273.166, 2.03709656, 529.69096509],
    [1324.292, 0.74246356, 11506.76976979],
    [901.855, 2.04505444, 26.2983198],
    [1199.167, 1.10962944, 1577.34354245],
    [857.223, 3.50849157, 398.14900341],
    [779.786, 1.17882652, 5223.6939198],
    [990.25, 5.2326813, 5884.92684658],
    [753.141, 2.53339054, 5507.55323867],
    [505.264, 4.58292563, 18849.22754997],
    [492.379, 4.2050664, 775.52261132],
    [356.655, 2.91954117, 0.0673103],
    [284.125, 1.89869034, 796.29800682],
    [242.81, 0.34481141, 5486.77784318],
    [317.087, 5.84901952, 11790.62908866],
    [271.039, 0.31488608, 10977.0788047],
    [206.16, 4.80646606, 2544.31441988],
    [205.385, 1.86947814, 5573.14280143],
    [202.261, 2.45767795, 6069.77675455],
    [126.184, 1.0830263, 20.77539549],
    [155.516, 0.83306074, 213.29909544],
    [115.132, 0.64544912, 0.98032107],
    [102.851, 0.63599847, 4694.00295471],
    [101.724, 4.26679821, 7.113547],
    [99.206, 6.2099294, 2146.16541648],
    [132.212, 3.41118276, 2942.46342329],
    [97.607, 0.68101272, 155.42039943],
    [85.128, 1.29870743, 6275.96230299],
    [74.651, 1.75508916, 5088.62883977],
    [101.895, 0.97569222, 15720.83878488],
    [84.711, 3.67080093, 71430.69561813],
    [73.547, 4.67926565, 801.82093112],
    [73.874, 3.50319443, 3154.6870849],
    [78.756, 3.03698313, 12036.46073489],
    [79.637, 1.80791331, 17260.15465469],
    [85.803, 5.98322631, 161000.68573767],
    [56.963, 2.78430398, 6286.59896834],
    [61.148, 1.81839811, 7084.89678112],
    [69.627, 0.83297597, 9437.76293489],
    [56.116, 4.38694881, 14143.49524243],
    [62.449, 3.97763881, 8827.39026987],
    [51.145, 0.28306865, 5856.47765912],
    [55.577, 3.47006009, 6279.55273164],
    [41.036, 5.36817351, 8429.24126647],
    [51.605, 1.33282747, 1748.01641307],
    [51.992, 0.18914946, 12139.55350911],
    [49, 0.48735065, 1194.44701022],
    [39.2, 6.16832995, 10447.3878396],
    [35.566, 1.77597315, 6812.76681509],
    [36.77, 6.04133859, 10213.28554621],
    [36.596, 2.56955239, 1059.38193019],
    [33.291, 0.59309499, 17789.84561978],
    [35.954, 1.70876112, 2352.86615377],
    [40.938, 2.39850882, 19651.0484811],
    [30.047, 2.73975124, 1349.86740966],
    [30.412, 0.44294464, 83996.84731811],
    [23.663, 0.48473568, 8031.09226306],
    [23.574, 2.0652772, 3340.6124267],
    [21.089, 4.14825464, 951.71840625],
    [24.738, 0.21484762, 3.59042865],
    [25.352, 3.16470953, 4690.47983636],
    [22.82, 5.22197888, 4705.73230754],
    [21.419, 1.42563736, 16730.4636896],
    [21.891, 5.55594303, 553.56940284],
    [20.3, 0.37133793, 283.85931887],
  ],
  [
    [628331966747.491, 0, 0],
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

const positiveModulo = (value: number, base: number) => ((value % base) + base) % base

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  return date
}

function localDate(date: Date): Date {
  return utcDate(date.getFullYear(), date.getMonth(), date.getDate())
}

function dateKey(date: Date): string {
  return date.toISOString().split('T', 1)[0]
}

/** 太阳黄经（度），输入为距 J2000 的天数。 */
function sunLongitude(daysSinceJ2000: number): number {
  const millennia = daysSinceJ2000 / 365250
  const centuries = millennia * 10
  let longitude = 0
  for (let series = 0; series < EARTH_LONGITUDE_TERMS.length; series += 1) {
    let sum = 0
    for (const [amplitude, phase, frequency] of EARTH_LONGITUDE_TERMS[series]) {
      sum += amplitude * Math.cos(phase + frequency * millennia)
    }
    longitude += millennia ** series * sum
  }
  const l = (longitude * 1e-8) / RAD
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
  const baseDays = (Date.UTC(year, 0, 5) - J2000) / DAY_MS
  SOLAR_TERMS.forEach((term, index) => {
    const targetLongitude = 285 + index * 15
    let days = baseDays + (index * 365.2422) / 24
    for (let iteration = 0; iteration < 5; iteration += 1) {
      days -= (positiveModulo(sunLongitude(days) - targetLongitude + 180, 360) - 180) / 0.985647
    }
    const date = new Date(J2000 + days * DAY_MS + (28800 - deltaSeconds(year + (index + 0.5) / 24)) * 1000)
    const rawDateKey = dateKey(date)
    terms.set(SOLAR_TERM_DATE_CORRECTIONS[rawDateKey] || rawDateKey, term)
  })
  return terms
}

interface CalendarLunarParts {
  month: string
  dayName: string
  yearName: string
  zodiac: string
}

function addMonths(date: Date, months: number): Date {
  const first = utcDate(date.getUTCFullYear(), date.getUTCMonth() + months, 1),
    lastDay = utcDate(first.getUTCFullYear(), first.getUTCMonth() + 1, 0).getUTCDate()
  first.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return first
}

function relativeDays(date: Date, today: Date): string {
  const diff = (date.getTime() - today.getTime()) / DAY_MS
  return diff === 0 ? '今天' : diff === 1 ? '明天' : `${Math.abs(diff)} 天${diff < 0 ? '前' : '后'}`
}

function formatLunarYear(lunar: CalendarLunarParts | null): string {
  return [lunar?.yearName && `${lunar.yearName}年`, lunar?.zodiac && `${lunar.zodiac}年`].filter(Boolean).join(' · ')
}

interface TimeCalendarOptions {
  component?: any
  sceneStyle?: string
  document?: Document
  now?: () => Date
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval; [key: string]: any }
}

export interface TimeCalendarHandle {
  dialog: HTMLDialogElement
  card: HTMLDivElement
  setDismiss: (dismissHandler: ((activation?: 'keyboard' | 'pointer') => void) | null) => void
  dispose: () => void
}

/**
 * 创建并打开万年历弹窗。
 *
 * 点击日期只更新底部详情，不触发任何外部动作 —— 这是「查看」而不是「选择日期」。
 */
export function createTimeCalendar({
  sceneStyle = 'default',
  document: calendarDocument = globalThis.document,
  now = () => new Date(),
  timers = (calendarDocument.defaultView || globalThis) as unknown as TimeCalendarOptions['timers'],
}: TimeCalendarOptions = {}): TimeCalendarHandle {
  const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
    const node = calendarDocument.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  const createButton = (className: string, label: string) => {
    const button = create('button', className, label)
    button.type = 'button'
    button.tabIndex = 0
    return button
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
    const item = createButton('hb-calendar-nav-button', label)
    item.dataset.calendarMove = String(offset)
    navigation.append(item)
  }
  const todayButton = navigation.querySelector('[data-calendar-move="0"]') as HTMLButtonElement
  const closeButton = createButton('hb-calendar-close', '×')
  closeButton.setAttribute('aria-label', '关闭日历')
  header.append(heading, navigation, closeButton)
  const weekdays = create('div', 'hb-calendar-weekdays')
  for (const [index, label] of [...WEEKDAYS].entries()) {
    weekdays.append(create('span', index >= 5 ? 'hb-calendar-weekend' : '', `周${label}`))
  }
  const days = create('div', 'hb-calendar-days')
  days.setAttribute('role', 'group')
  days.setAttribute('aria-label', '选择日期')
  const cells = Array.from({ length: 42 }, () => {
    const cell = createButton('hb-calendar-day', '')
    const number = create('span', 'hb-calendar-day-number')
    const caption = create('span', 'hb-calendar-day-caption')
    cell.append(number, caption)
    days.append(cell)
    return { cell, number, caption }
  })
  const footer = create('footer', 'hb-calendar-details')
  footer.setAttribute('aria-live', 'polite')
  const dateDetail = create('strong', 'hb-calendar-date-detail')
  const relativeDetail = create('span', 'hb-calendar-relative')
  const lunarDetail = create('span', 'hb-calendar-lunar-detail')
  const badges = create('span', 'hb-calendar-badges')
  footer.append(dateDetail, relativeDetail, lunarDetail, badges)
  card.append(header, weekdays, days, footer)
  dialog.append(card)

  let today = localDate(now())
  let focusDate = today
  const lunarCache = new Map<number, CalendarLunarParts | null>()
  const termCache = new Map<number, Map<string, string>>()
  const lunarOf = (date: Date): CalendarLunarParts | null => {
    const key = date.valueOf()
    if (lunarCache.has(key)) return lunarCache.get(key) ?? null
    const parts = chineseCalendarParts(date, { year: 'numeric', timeZone: 'UTC' })
    if (!parts) {
      lunarCache.set(key, null)
      return null
    }
    const relatedYearNumber = Number(parts.relatedYear),
      sexagenaryYear = Number.isInteger(relatedYearNumber) ? relatedYearNumber - 1984 : null,
      yearName =
        parts.yearName ||
        (sexagenaryYear === null
          ? ''
          : HEAVENLY_STEMS[positiveModulo(sexagenaryYear, 10)] + EARTHLY_BRANCHES[positiveModulo(sexagenaryYear, 12)]),
      branchIndex = EARTHLY_BRANCHES.indexOf(yearName[1] || ' '),
      lunar: CalendarLunarParts = {
        month: parts.month.replace('十一月', '冬月').replace('十二月', '腊月'),
        dayName: parts.dayName,
        yearName,
        zodiac: ZODIAC[branchIndex] || '',
      }
    lunarCache.set(key, lunar)
    return lunar
  }
  const labelsOf = (date: Date) => {
    const lunar = lunarOf(date),
      nextDayLunar = lunar?.month === '腊月' ? lunarOf(new Date(date.valueOf() + DAY_MS)) : null,
      lunarFestival =
        nextDayLunar?.month === '正月' && nextDayLunar.dayName === '初一'
          ? '除夕'
          : LUNAR_FESTIVALS[`${lunar?.month}${lunar?.dayName}`],
      solarFestival = SOLAR_FESTIVALS[`${date.getUTCMonth() + 1}-${date.getUTCDate()}`],
      year = date.getUTCFullYear()
    if (!termCache.has(year)) termCache.set(year, calendarSolarTerms(year))
    const term = termCache.get(year)!.get(dateKey(date)),
      labels = [lunarFestival, solarFestival, term].filter(Boolean) as string[],
      subtitle = labels[0] || (lunar?.dayName === '初一' ? lunar.month : lunar?.dayName) || ''
    return { lunar, labels, subtitle }
  }

  function render({ focusDate: shouldFocus = false }: { focusDate?: boolean } = {}): void {
    if (lunarCache.size > 500) lunarCache.clear()
    if (termCache.size > 12) termCache.clear()
    const year = focusDate.getUTCFullYear(),
      month = focusDate.getUTCMonth(),
      firstDay = utcDate(year, month, 1),
      gridStart = firstDay.valueOf() - positiveModulo(firstDay.getUTCDay() - 1, 7) * DAY_MS,
      focusValue = focusDate.valueOf(),
      todayValue = today.valueOf()
    let focusCell: HTMLButtonElement | undefined
    monthLabel.textContent = `${year} 年 ${month + 1} 月`
    todayButton.disabled = focusValue === todayValue
    cells.forEach(({ cell, number, caption }, index) => {
      const timestamp = gridStart + index * DAY_MS,
        date = new Date(timestamp),
        info = labelsOf(date),
        isToday = timestamp === todayValue,
        isFocus = timestamp === focusValue
      cell.dataset.calendarDate = dateKey(date)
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
      cell.setAttribute('aria-label', [dateKey(date), info.subtitle, isToday && '今天'].filter(Boolean).join(' '))
      number.textContent = String(date.getUTCDate())
      caption.textContent = info.subtitle
      if (isFocus) focusCell = cell
    })
    const { lunar, labels } = labelsOf(focusDate)
    yearLabel.textContent = formatLunarYear(lunar)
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
    if (shouldFocus) focusCell?.focus({ preventScroll: true })
  }

  let pointerActivated = false
  let dismissHandler: ((activation?: 'keyboard' | 'pointer') => void) | null = null
  const markPointerActivation = () => {
    pointerActivated = true
  }
  const onClick = (event: MouseEvent) => {
    event.stopPropagation()
    if (event.detail > 0 && !pointerActivated) return
    const target = event.target as Element | null
    if (target === closeButton) {
      dismissHandler?.(
        (event as PointerEvent).detail === 0 && !(event as PointerEvent).pointerType ? 'keyboard' : 'pointer',
      )
      return
    }
    const day = target?.closest('[data-calendar-date]') as HTMLElement | null
    const move = target?.closest('[data-calendar-move]') as HTMLButtonElement | null
    if (day?.dataset.calendarDate) {
      focusDate = new Date(day.dataset.calendarDate)
      render({ focusDate: true })
      return
    }
    if (move && !move.disabled) {
      const offset = Number(move.dataset.calendarMove)
      focusDate = offset ? addMonths(focusDate, offset) : today
      render({ focusDate: !offset })
    }
  }
  card.addEventListener('pointerdown', markPointerActivation, { once: true })
  card.addEventListener('click', onClick)
  render()

  const stopTicker = mountVisibleClock(
    () => {
      const current = localDate(now())
      if (current.valueOf() !== today.valueOf()) {
        today = current
        render()
      }
    },
    1000,
    calendarDocument,
    timers,
  )

  return {
    dialog,
    card,
    setDismiss(handler) {
      dismissHandler = handler
    },
    dispose() {
      dismissHandler = null
      stopTicker()
      card.removeEventListener('pointerdown', markPointerActivation)
      card.removeEventListener('click', onClick)
      lunarCache.clear()
      termCache.clear()
    },
  }
}
