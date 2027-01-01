// @ts-nocheck
// Ported from upstream 1.0.2 screensaver-faces.js.
import { drawArrival as R } from './arrival'
import { getZonedParts } from '@/core/format/text'
const V = (t) => String(t).padStart(2, '0'),
  q = [
    'M42 0C15 0 0 23 0 61V71C0 109 15 132 42 132S84 109 84 71V61C84 23 69 0 42 0Z',
    'M0 25L34 1V132',
    'M1 36C4 14 20 0 43 0C66 0 82 15 82 36C82 53 72 65 54 82L0 131H85',
    'M2 32C5 10 23 0 43 0C65 0 80 12 80 32C80 51 65 64 44 64H33M44 64C70 64 85 76 85 97C85 118 67 132 43 132C19 132 3 120 0 100',
    'M70 132V1H64L0 91V94H92',
    'M79 1H10L4 65C13 54 26 47 42 47C67 47 84 64 84 89C84 114 66 132 42 132C21 132 5 121 0 101',
    'M82 29C79 12 65 0 45 0C15 0 0 26 0 72C0 111 16 132 44 132C68 132 86 114 86 89C86 65 69 48 45 48C22 48 3 66 3 88',
    'M0 1H84V4L26 132',
    'M42 61C20 61 6 48 6 31C6 13 21 0 42 0S78 13 78 31C78 48 64 61 42 61C17 61 0 75 0 96C0 117 17 132 42 132S84 117 84 96C84 75 67 61 42 61Z',
    'M4 103C8 121 21 132 41 132C72 132 86 106 86 60C86 21 70 0 42 0C18 0 0 18 0 43C0 67 17 84 41 84C64 84 83 66 83 44',
  ]
function _(t, r, uid) {
  const s = r === 'silk',
    e = { simple: 5.6, silk: 21, arrival: 5.85 }[r],
    c = e + (s ? 14 : 19)
  let a = e / 2 + 1,
    l = ''
  for (const i of t)
    if (i === ':') {
      const n = e * 0.36 + 3.2
      ;(a += n - e / 2),
        (l += `<g stroke="none" fill="currentColor"><circle cx="${a}" cy="41" r="${n}"/><circle cx="${a}" cy="94" r="${n}"/></g>`),
        (a += n + c - e / 2)
    } else {
      const n = i === '1'
      n && (a += 2),
        (l += `<path d="${q[+i]}" transform="translate(${a} 0)"/>`),
        (a += (n ? 34 : i === '4' ? 92 : 85) + c)
    }
  const p = a - c + 1 + e / 2,
    u = Math.max(p, s ? 432 : 390),
    $ = s ? `url(#${uid}-glass)` : 'currentColor',
    m = s
      ? `<defs><linearGradient id="${uid}-glass" x1="0" y1="0" x2=".17" y2="1" gradientUnits="objectBoundingBox">
     <stop stop-color="#fff"/><stop offset=".52" stop-color="#fff" stop-opacity=".94"/><stop offset="1" stop-color="#f2edff" stop-opacity=".71"/></linearGradient></defs>`
      : ''
  return `<svg role="img" aria-label="${t}" viewBox="${(p - u) / 2} ${-e / 2 - 1} ${u} ${134 + e}" preserveAspectRatio="none">
    ${m}<g fill="none" stroke="${$}" stroke-width="${e}" stroke-linejoin="round" stroke-linecap="round">${l}</g></svg>`
}
function D(t) {
  return Array.from({ length: 60 }, (r, s) => {
    const e = s % 5 === 0
    return `<g transform="rotate(${6 * s})">${s === t ? '<circle cy="-294" r="13" fill="#ffac54" opacity=".08"/><circle cy="-294" r="6.1" fill="#ffb55f"/>' : `<path d="M0 -300v${e ? 17 : 8}" stroke="${e ? '#d4d1c7' : '#777982'}" opacity="${e ? 0.76 : 0.64}" stroke-width="${e ? 2.55 : 1.45}" stroke-linecap="round"/>`}</g>`
  }).join('')
}
function F(t) {
  return `<svg viewBox="0 0 28 23" aria-hidden="true">${t ? '<path fill="#ffd492" d="M16.7 1.4A8 8 0 1 0 26.6 11 9.5 9.5 0 0 1 16.7 1.4Z"/>' : '<circle fill="#ffc472" cx="17.3" cy="9.2" r="8"/>'}<path d="M5 21.5a4.5 4.5 0 0 1-.5-9A6.3 6.3 0 0 1 16.7 11a5.35 5.35 0 1 1 1.1 10.5Z" fill="#e9eef8" fill-opacity=".94"/></svg>`
}
const w = [
  'M50 0C16 0 2 29 2 72S16 144 50 144S98 115 98 72S84 0 50 0ZM50 22C67 22 73 41 73 72S67 122 50 122S27 103 27 72S33 22 50 22Z',
  'M10 32L48 3H70V141H44V32L10 57Z',
  'M4 46C4 18 23 0 51 0C79 0 96 17 96 41C96 58 87 71 69 88L36 119H97V141H4V122L55 72C67 60 71 53 71 42C71 30 63 22 50 22C37 22 28 31 28 46Z',
  'M4 43C6 17 24 0 51 0C78 0 94 15 94 37C94 53 85 64 72 68V69C89 72 99 84 99 102C99 127 79 144 50 144C21 144 3 128 1 101H26C27 114 36 122 50 122C65 122 73 114 73 101C73 88 64 80 47 80H35V60H47C61 60 69 52 69 40C69 29 62 22 50 22C38 22 30 30 29 43Z',
  'M59 3H88V91H101V113H88V141H64V113H0V91ZM64 33H63L24 91H64Z',
  'M12 3H92V25H33L30 59C36 53 45 49 56 49C80 49 98 67 98 95C98 124 79 144 50 144C23 144 5 129 2 103H27C29 115 37 122 50 122C64 122 73 111 73 96C73 80 64 70 50 70C40 70 33 75 28 82H5Z',
  'M96 38H71C69 28 63 22 52 22C36 22 27 38 26 67H27C34 57 45 52 58 52C82 52 99 70 99 97C99 124 79 144 51 144C19 144 1 119 1 75C1 27 19 0 52 0C76 0 93 15 96 38ZM51 73C38 73 28 83 28 97S38 123 51 123S74 112 74 97S65 73 51 73Z',
  'M4 3H96V24L40 141H12L69 26H4Z',
  'M50 0C77 0 94 15 94 37C94 51 86 62 74 68C89 73 99 86 99 103C99 127 79 144 50 144S1 127 1 103C1 86 11 73 26 68C14 62 6 51 6 37C6 15 23 0 50 0ZM50 21C39 21 30 29 30 40C30 52 39 60 50 60S70 52 70 40C70 29 61 21 50 21ZM50 79C36 79 26 88 26 101C26 114 36 123 50 123S74 114 74 101C74 88 64 79 50 79Z',
]
function T(t) {
  const r = (s) => (s === '9' ? `<path transform="rotate(180 50 72)" d="${w[6]}"/>` : `<path d="${w[Number(s)]}"/>`)
  return `<svg viewBox="0 0 212 144" aria-hidden="true" preserveAspectRatio="none" fill="currentColor" fill-rule="evenodd">
    ${r(t[0])}<g transform="translate(112 0)">${r(t[1])}</g></svg>`
}
const M = (t, r, s = '') => `<div class="leaf ${t} ${s}"><div>${r}</div></div>`
function Z(t, r, s) {
  const e = t.dataset.time
  if (e === r && (s || !t.querySelector('.fall'))) return
  const c = T(r)
  clearTimeout(t.settle), (t.dataset.time = r)
  const a = M('upper', c) + M('lower', c)
  if (!s || !e || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    t.innerHTML = a
    return
  }
  const l = T(e)
  ;(t.innerHTML = M('upper', c) + M('lower', l, 'pending') + M('upper', l, 'fall') + M('lower', c, 'land')),
    (t.settle = setTimeout(() => {
      t.innerHTML = a
    }, 760))
}
const A = [
  ['\u66AE\u971E', '#080525', '#211242', '#5941ed', '#a693ff', '#ff88ca', '#ffb082', '#ffdec1'],
  ['\u6781\u5149', '#020d19', '#0b2b43', '#125acb', '#69bcff', '#24e6ce', '#68edd1', '#d5fee0'],
  ['\u6668\u66E6', '#140717', '#451231', '#93339b', '#fa86bb', '#f36a64', '#ffb14d', '#fff1c9'],
  ['\u6708\u534E', '#020513', '#101539', '#2951a1', '#509aea', '#7e91ff', '#cfb7ff', '#ddeaff'],
]
function U(t, r, uid) {
  const s = (o, d) => Array.from({ length: o }, (h, k) => d(k)).join(''),
    [, e, c, a, l, p, u, $] = A[r],
    m = [a, l, p, $, u, p, l],
    i = (o) => o.map((d, h) => `<stop offset="${h / (o.length - 1)}" stop-color="${d}"/>`).join(''),
    n = (o, d) =>
      `<linearGradient id="${uid}-${o}" gradientUnits="userSpaceOnUse" x1="-90" x2="1690" y1="0" y2="0">${i(d)}</linearGradient>`,
    g = (o, d) =>
      `<radialGradient id="${uid}-${o}"><stop stop-color="${d}" stop-opacity=".84"/><stop offset=".48" stop-color="${d}" stop-opacity=".32"/><stop offset="1" stop-color="${d}" stop-opacity="0"/></radialGradient>`
  function v(o, d, h, k, E) {
    const B = (C) => o.map((f, L) => +(f + (d[L] - f) * C).toFixed(1)),
      G = (C) => {
        const f = B(C)
        return `M${f.slice(0, 2)}C${f.slice(2)}`
      },
      b = (C, f, L, j = '') => `<path d="${G(C)}" stroke-width="${f}" opacity="${L}" ${j}/>`
    let x = `<g fill="none" stroke="url(#${uid}-${h})" opacity="${k}">`
    return (
      (x += b(0.06, 124, 0.49, `filter="url(#${uid}-${E})"`) + b(0.02, 25, 0.71, `filter="url(#${uid}-mist)"`)),
      (x += s(78, (C) => {
        const f = C / 77
        return b(f * f, 3.3 + 3 * f, (0.064 * (1 - f) ** 1.25 + 0.034 * (1 - f)).toFixed(3))
      })),
      (x += s(26, (C) => b((C / 25) ** 1.85, 0.9, (0.23 * (1 - C / 26)).toFixed(3)))),
      x + b(0, 2, 0.6) + '</g>'
    )
  }
  const H = v(
      [-130, 90, 160, 36, 364, 284, 629, 226, 929, 161, 1099, -291, 1730, 78],
      [-130, 535, 201, 225, 351, 252, 629, 225, 938, 196, 1234, 84, 1730, -382],
      'top',
      0.87,
      'fog',
    ),
    y = v(
      [-130, 770, 180, 594, 433, 946, 815, 857, 1215, 764, 1278, 324, 1730, 415],
      [-130, 1170, 390, 1240, 537, 974, 815, 857, 1272, 667, 1518, 850, 1730, 31],
      'front',
      1,
      'fog',
    ),
    S = v(
      [-130, 516, 121, 590, 292, 961, 744, 913, 1189, 866, 1495, 599, 1730, 744],
      [-130, 930, 278, 543, 364, 838, 744, 912, 1226, 1006, 1550, 823, 1730, 181],
      'back',
      0.58,
      'fog',
    )
  t.innerHTML = `<svg viewBox="0 0 1600 1000" preserveAspectRatio="none"><defs>
    ${n('top', [u, $, p, l, a, e])}
    ${n('front', m)}${n('back', [a, l, p, a, l, u])}
    ${g('inkBlue', a)}${g('pearl', p)}${g('apricot', u)}
    <filter id="${uid}-fog" x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="72"/></filter>
    <filter id="${uid}-mist" x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="17"/></filter>
    <radialGradient id="${uid}-night">${i([c, e])}</radialGradient>
    </defs><rect width="1600" height="1000" fill="url(#${uid}-night)"/>
    <ellipse cx="620" cy="20" rx="793" ry="381" fill="url(#${uid}-inkBlue)"/>
    <ellipse cx="1354" cy="751" rx="550" ry="429" fill="url(#${uid}-pearl)" opacity=".64"/>
    <ellipse cx="146" cy="794" rx="597" ry="448" fill="url(#${uid}-inkBlue)" opacity=".67"/>
    <g class="wave">${H}${S}</g>
    <g class="wave near"><ellipse cx="942" cy="890" rx="642" ry="189" fill="url(#${uid}-apricot)" opacity=".48"/>${y}</g>
  </svg>`
}
const PALETTE_KEYS = ['dusk', 'aurora', 'dawn', 'moon']
export const SAVER_PALETTE_SWATCHES = new Map(
  PALETTE_KEYS.map((key, index) => {
    const row = A[index]
    return [key, `linear-gradient(135deg, ${row[7]} 0%, ${row[5]} 48%, ${row[3]} 100%)`]
  }),
)
export const SAVER_STYLES = new Map([
  ['simple', '\u6781\u7B80\u65F6\u949F'],
  ['silk', '\u6D41\u5149\u65F6\u949F'],
  ['flip', '\u7FFB\u9875\u65F6\u949F'],
  ['arrival', '\u5F52\u5BB6'],
])
export const SAVER_PALETTES = new Map(['dusk', 'aurora', 'dawn', 'moon'].map((t, r) => [t, A[r][0]]))
export const SAVER_MINUTES = [1, 3, 5, 10, 15, 30]
export const SAVER_DEFAULTS = Object.freeze({
  schemaVersion: 1,
  enabled: !1,
  idleMinutes: 5,
  style: 'simple',
  scene: 'city',
  palette: 'dusk',
  motion: !0,
})
let faceSeq = 0
export function createSaverFace(t, r) {
  const uid = `hbss-${++faceSeq}`
  const s = r.style,
    e = document.createElement('div')
  ;(e.className = 'hbss-face'), (e.dataset.face = s)
  const c = '<div class="digits"></div><div class="details"></div>'
  if (s === 'flip') e.innerHTML = '<div class="board"><div class="pair"></div><div class="pair"></div></div>'
  else if (s === 'arrival')
    e.innerHTML = `<svg class="neighbourhood" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round"></svg><div class="arrival-time">${c}</div>`
  else if (s === 'silk') {
    e.innerHTML = `<div class="ribbons" aria-hidden="true"></div><div class="silk-type">${c}</div>`
    const i = e.firstElementChild
    U(i, Math.max(0, PALETTE_KEYS.indexOf(r.palette)), uid), r.motion === !1 && i.classList.add('still')
  } else
    e.innerHTML = `<div class="dial"><svg class="ticks" viewBox="-310 -310 620 620" aria-hidden="true"></svg>${c}</div>`
  t.replaceChildren(e)
  const a = e.querySelectorAll('.pair'),
    l = e.querySelector('.neighbourhood')
  let p, u, $
  function m(i: Date, n: string, g: string | null = null) {
    // 与经典屏保一致：按应用时区拆解时间 / 日期，避免主机时区与服务端配置不一致。
    const zoned = getZonedParts(i, {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    })
    const v = V(Number(zoned.hour) || 0),
      H = V(Number(zoned.minute) || 0),
      y = `${v}:${H}`
    if (s === 'flip') {
      Z(a[0], v, !0), Z(a[1], H, !0), e.setAttribute('aria-label', y)
      return
    }
    if (l) {
      const o = e.clientWidth,
        d = e.clientHeight,
        h = d && o ? o / d : 1.6
      ;(!p || u !== h || e.dataset.period !== n) &&
        ((e.dataset.period = n), (u = h), (p = R(l, Math.max(240, 900 * h), r.scene === 'cabin', n === 'day', uid)))
    }
    y !== $ &&
      ((e.querySelector('.digits').innerHTML = _(y, s, uid)),
      s === 'simple' && (e.querySelector('.ticks').innerHTML = D(Number(zoned.minute) || 0)),
      ($ = y))
    const month = Number(zoned.month) || i.getMonth() + 1,
      day = Number(zoned.day) || i.getDate(),
      year = Number(zoned.year) || i.getFullYear(),
      weekday = new Date(year, month - 1, day).getDay()
    const S = e.querySelector('.details')
    if (
      ((S.innerHTML = `<span class="date"><span>${month}\u6708${day}\u65E5</span><span>\u661F\u671F${'\u65E5\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D'[weekday]}</span></span>`),
      g && !l)
    ) {
      const o = document.createElement('span')
      ;(o.className = 'weather'), (o.innerHTML = F(n === 'night')), o.append(g), S.append(o)
    }
    e.setAttribute('aria-label', `${y} ${month}\u6708${day}\u65E5`)
  }
  return {
    update: m,
    exit(i) {
      p?.(i), l && (e.lastElementChild.style.opacity = String(Math.max(0, 1 - i * 3)))
      const n = 1 - Math.max(0, (i - 0.56) / 0.44)
      return ((e.style.opacity = String(n)), n < 1)
    },
    dispose() {
      for (const i of a) clearTimeout(i.settle)
      e.remove()
    },
  }
}
