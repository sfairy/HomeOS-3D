// @ts-nocheck
// Ported from upstream 1.0.2 screensaver-arrival.js (SVG skyline renderer).
export function drawArrival(x, r, p, i) {
  const V = (n, t, $, e = 1) => `<g transform="translate(${n} ${t}) scale(${e})">${$}</g>`,
    a = (n, t = 'none', $ = 'none', e = 1, c = 1) =>
      `<path d="${n}" fill="${t}" stroke="${$}" stroke-width="${e}" opacity="${c}"/>`,
    d = (n, t, $, e, c, o = 0, f = 'none') =>
      `<rect x="${n}" y="${t}" width="${$}" height="${e}" fill="${c}" rx="${o}" stroke="${f}"/>`,
    v = (n, t, $, e, c, o = 1) => `<ellipse cx="${n}" cy="${t}" rx="${$}" ry="${e}" fill="${c}" opacity="${o}"/>`,
    u = (n, t) => Array.from({ length: n }, ($, e) => t(e)).join(''),
    Q = (n) => Math.min(1, Math.max(0, n)),
    Z = (n) => Q(n) ** 2 * (3 - 2 * Q(n)),
    m = (n, t, $ = !1) => {
      const e = $ ? 'radialGradient' : 'linearGradient'
      return `<${e} id="hbss-${n}" ${$ ? '' : 'x2="0" y2="1"'}>${t.map(([c, o, f = 1]) => `<stop offset="${c}" stop-color="${o}" stop-opacity="${f}"/>`).join('')}</${e}>`
    }
  let g = 11571,
    q
  const M = () => ((g = (Math.imul(g, 1664525) + 1013904223) >>> 0), g / 4294967296),
    B = () => `<defs>
    ${m(
      'sky',
      i
        ? [
            [0, '#83b6db'],
            [0.39, '#bfdbed'],
            [0.71, '#eaf1ee'],
            [1, '#9ebfd3'],
          ]
        : [
            [0, '#020811'],
            [0.27, '#0a182d'],
            [0.5, '#193557'],
            [0.64, '#405f82'],
            [0.76, '#9c827d'],
            [0.85, '#19314b'],
            [1, '#050d16'],
          ],
    )}
    ${m(
      'mist',
      [
        [0, '#89c7ff', 0.16],
        [0.6, '#7da9f7', 0.08],
        [1, '#95c1ff', 0],
      ],
      !0,
    )}
    ${m(
      'moonLight',
      i
        ? [
            [0, '#fffde9', 0.97],
            [0.42, '#fffbe3', 0.38],
            [1, '#fffbe3', 0],
          ]
        : [
            [0, '#dceaff', 0.51],
            [0.32, '#bad6ff', 0.18],
            [0.55, '#90c2ff', 0.06],
            [1, '#7aabff', 0],
          ],
      !0,
    )}
    ${m(
      'silver',
      i
        ? [
            [0, '#fffef3'],
            [1, '#fff9dc'],
          ]
        : [
            [0, '#fff9df'],
            [0.55, '#f5f1d8'],
            [1, '#c3d5ed'],
          ],
    )}
    ${m(
      'lake',
      i
        ? [
            [0, '#9dbed0'],
            [0.39, '#698fa9'],
            [1, '#32536d'],
          ]
        : [
            [0, '#243b55'],
            [0.5, '#091728'],
            [1, '#030912'],
          ],
    )}
    ${m(
      'block',
      i
        ? [
            [0, '#405f78'],
            [1, '#192f42'],
          ]
        : [
            [0, '#152538'],
            [1, '#050d17'],
          ],
    )}
    ${m(
      'coldPane',
      i
        ? [
            [0, '#7fa2bd'],
            [0.53, '#57758f'],
            [1, '#395970'],
          ]
        : [
            [0, '#20374c'],
            [0.54, '#12273d'],
            [1, '#0c1b2b'],
          ],
    )}
    ${m('inkFade', [
      [0, '#030913', 0],
      [0.42, '#03070e', 0.24],
      [1, '#01050a', 0.97],
    ])}
    ${m(
      'glow',
      [
        [0, '#ffe5a9'],
        [0.2, '#ffcb71', 0.77],
        [0.46, '#ffad53', 0.34],
        [0.71, '#ff8329', 0.1],
        [1, '#ff870a', 0],
      ],
      !0,
    )}
  </defs>`,
    E = (n) => (i ? '' : n)
  function _() {
    const n = r * (r < 700 ? 0.168 : 0.214),
      t = r < 700 ? 371 : 281,
      $ = Math.max(18, Math.min(36, r * 0.034))
    return (
      d(-r, -300, 3 * r, 1500, 'url(#hbss-sky)') +
      v(r * 0.27, 517, r * 0.74, 409, 'url(#hbss-mist)') +
      E(
        u(Math.round(r / 6), (e) => {
          const c = M() * r,
            o = 35 + M() * 493,
            f = 0.35 + 1.15 * M() ** 4
          return (
            v(c, o, f, f, '#c4e4ff', 0.22 + M() * 0.58) +
            (e % 36 === 0 ? a(`M${c - 3.7} ${o}h7.4M${c} ${o - 4.5}v9`, 'none', '#dcf1ff', 0.8, 0.65) : '')
          )
        }),
      ) +
      v(n, t, $ * 4.3, $ * 4.3, 'url(#hbss-moonLight)') +
      v(n, t, $, $, 'url(#hbss-silver)') +
      u(12, () =>
        a(
          `M${M() * r - 33} ${t + 10 + M() * 220}q77 -4 162 0q-95 2 -162 0`,
          i ? '#fffef8' : '#b5c8ef',
          'none',
          0,
          i ? 0.16 : 0.08,
        ),
      )
    )
  }
  function w(n, t, $, e, c = 0) {
    let o = ''
    for (let f = -160; f < r + 200; f += 16) {
      const s =
        n -
        t *
          (0.39 * Math.sin(f / e + c) +
            0.26 * Math.sin((f / e) * 2.9 + 12) +
            0.17 * Math.sin((f / e) * 5.3) +
            M() * 0.066)
      o += (o ? 'L' : 'M') + f + ' ' + s
    }
    return a(o + 'V1100H-160Z', $, '#7394b740', 1.1)
  }
  function F(n, t, $) {
    let e = '',
      c = -75
    for (; c < r + 90; ) {
      const o = 13 + M() * 37,
        f = 22 + M() ** 2 * t,
        s = M() > 0.43 ? 8 : 0
      ;(e += V(c, n, a(`M0 0V${-f}H${o * 0.24}v${-s}h${o * 0.5}v${s}H${o}V0Z`, $, '#769bc248', 0.9))),
        M() > 0.61 && (e += a(`M${c + o / 2} ${n - f - s}v${-M() * 29}`, 'none', '#82a9cc7d'))
      for (let l = 10; l < f - 3; l += 9)
        M() < 0.4 && (e += d(c + 4 + M() * (o - 10), n - l, 2 + M() * 3, 1.8, '#82a5c688'))
      c += o + 1 + M() * 5
    }
    return e
  }
  function C() {
    const n = Math.max(420, r * 0.51),
      t = Math.min(126, r * 0.087),
      $ = n * 0.26,
      e = n * 0.79,
      c = e - $
    let o = `M-150 0H${n + 260}M-120 -12Q${$ * 0.6} -12 ${$} ${-t}Q${($ + e) / 2} ${t - 19} ${e} ${-t}Q${e + n * 0.18} -12 ${n + 210} -12`
    for (const f of [$, e]) o += `M${f - 6} 63l3 ${-t - 72}h6l3 ${t + 72}M${f + 7} 63V${-t + 12}`
    for (let f = 1; f < 28; f++) {
      const s = f / 28
      o += `M${$ + c * s} 0V${-t + 2 * s * (1 - s) * (2 * t - 19)}`
    }
    return V(
      0,
      607,
      d(-100, 0, n + 400, 6, '#071121') +
        a(o, 'none', '#091629', 3.5) +
        a(o, 'none', '#7ea4ca', 1.1, 0.86) +
        u(55, (f) => d((f * n) / 55, -1.8, 1.5, 1.5, '#b3d6ed')),
    )
  }
  function H(n, t, $, e, c, o) {
    return u(n, () => {
      const f = t + M() * ($ - t),
        s = c * (0.4 + M() * 0.6)
      let l = 'M0 -100'
      for (let b = 0; b < 10; b++) {
        const h = 3 + b * 1.56
        l += `L${h} ${-90 + b * 9}l${-h * 0.54} -2`
      }
      l += 'L0 0'
      for (let b = 9; b >= 0; b--) {
        const h = 4 + b * 1.55
        l += `L${-h * 0.38} ${-92 + b * 9}l${-h * 0.62} 2`
      }
      return V(f, e + M() * 13, a(l + 'Z', o), s / 100)
    })
  }
  function D() {
    function n(t, $, e, c) {
      return V(
        t,
        $,
        a(`M-20 ${e}V16h7V7h5V0H8v7h5v9h7V${e}`, i ? '#607f99' : '#12283e', '#6184a9', 1) +
          a(`M0 0v-33M-16 22V${e}M14 22V${e}M-9 10V${e}M8 10V${e}`, 'none', '#6c89a9', 1, 0.52) +
          u(13, (o) => d(-12, 21 + o * 10, 24, 0.8, '#aff0fd46')),
        c,
      )
    }
    return (
      n(r * 0.066, 469, 255, 0.86) +
      n(r * 0.292, 407, 238, 1.1) +
      n(r * 0.337, 462, 252, 0.9) +
      n(r * 0.892, 419, 250, 1.12) +
      n(r * 0.951, 485, 231, 0.88)
    )
  }
  function I() {
    const n =
      d(-200, 658, r + 400, 410, 'url(#hbss-lake)') +
      u(190, () => d(M() * r, 663 + M() ** 2 * 183, M() * 29 + 1, 0.6 + M() * 0.8, '#839db53d'))
    return p
      ? w(528, 102, i ? '#9cb9cb' : '#20374e', 119, 1.8) +
          w(571, 126, i ? '#64899f' : '#122a40', 171) +
          H(155, -45, r + 105, 660, 89, i ? '#3b6276' : '#0c1b2c') +
          n
      : w(596, 65, i ? '#b0c9d6' : '#23384f', 112) +
          F(651, 146, i ? '#89a9bf' : '#1c334d') +
          D() +
          F(660, 101, i ? '#54758d' : '#102238') +
          n +
          C()
  }
  function L(n, t, $, e = !0, c = !1) {
    const o = $ * 0.625
    c && (q = { x: n + $ / 2, y: t + o / 2, w: $ })
    const f =
        Math.round(n + t) % 4 === 1 ? a(`M0 0h${$ * 0.26}Q${$ * 0.07} ${o * 0.5} ${$ * 0.19} ${o}H0Z`, '#0d1a28') : '',
      s = e
        ? a(`M-6 ${o + 5}v-14H${$ + 6}v14M-6 ${o - 6}H${$ + 6}`, 'none', '#5c7891', 1.15) +
          u(Math.round($ / 7), (l) => d(l * 7 + 3, o - 6, 1, 11, '#41566b'))
        : ''
    return V(
      n,
      t,
      d(-3, -3, $ + 6, o + 6, '#07111e', 0.8, '#526c84') +
        d(0, 0, $, o, 'url(#hbss-coldPane)') +
        f +
        a(`M${$ * 0.32} 0v${o}M${$ * 0.68} 0v${o}M0 ${o * 0.23}H${$}`, 'none', '#08111f', 2.5) +
        d(-6, o + 4, $ + 12, 4, '#111d2c', 0, '#607f9d') +
        s,
    )
  }
  function A(n, t, $, e, c = !1) {
    const o = $ * (e + 27) + 16,
      f = o * 0.17
    let s =
      d(n, t, o, 950 - t, 'url(#hbss-block)', 0, '#6083a3') +
      a(`M${n + o} ${t}l${f} 12V950H${n + o}Z`, i ? '#243d54' : '#09121f', '#46647e', 1.2) +
      a(`M${n - 5} ${t - 6}h${o + 10}v8H${n - 5}Z`, '#101c2f', '#8faec7', 1.7) +
      d(n + o * 0.58, t - 27, o * 0.29, 21, '#0d1a2a', 0, '#7795b2')
    c &&
      (s +=
        a(
          `M${n + 14} ${t - 7}v-19h${o * 0.44}v19M${n + 58} ${t - 26}v-36m-18 8h38m-31 8h22M${n + 82} ${t - 26}v-11h20v11`,
          'none',
          '#799bb5',
          1.4,
        ) +
        u(8, (l) => d(n + 21 + l * (o * 0.053), t - 26, 1, 20, '#5b7b96')) +
        a(`M${n + o * 0.8} ${t - 27}v-20h8v20`, '#102031', '#7494af', 1.2))
    for (let l = 0; l < $; l++) {
      const b = n + 22 + l * (e + 27)
      s += d(b - 5, t + 4, e + 11, 910 - t, '#02091343')
      for (let h = 0, k = t + 21; k < 812 - e * 0.625; h++, k += e * 0.625 + 29)
        s += L(b, k, e, l % 2 === 0, c && l === 1 && h === 1)
    }
    for (let l = t + 22; l < 840; l += e * 0.625 + 29)
      s += a(`M${n + o + f * 0.3} ${l}l${f * 0.4} 4v${e * 0.47}l${-f * 0.4} -4Z`, '#050f1b', '#344f69', 1.1)
    return s
  }
  function J() {
    const n = 69 * Math.min(1.1, Math.max(0.7, r / 1250)),
      t = 3 * (n + 27) + 16,
      $ = r * 0.615 - t / 2,
      e = 2 * (n * 0.82 + 27) + 16
    return A($ - e - e * 0.17 - 3, 551, 2, n * 0.82) + A($ + t + t * 0.17 + 14, 516, 2, n * 0.92) + A($, 434, 3, n, !0)
  }
  function K() {
    const n = Math.min(532, r * 0.76),
      t = (r - n) * 0.5,
      $ = 592,
      e = n * 0.56,
      c = Math.min(101, n * 0.202),
      o = $ - e * 0.48,
      f = t + e * 0.5,
      s = t + n + 25
    return (
      d(t + e * 0.53, $ - 13, n - e * 0.53, 868 - $, 'url(#hbss-block)', 0, '#7899ae') +
      u(18, (b) => d(t + e * 0.54 + (b * (n - e * 0.54)) / 18, $ - 11, 1, 103, '#516e8959')) +
      a(`M${f} ${o}H${s - 64}L${s} ${$ - 13}H${f}Z`, '#0b1726', '#84a3b6', 1.8) +
      u(8, (b) => a(`M${f + (b * (s - 64 - f)) / 8} ${o}l64 ${$ - 13 - o}`, 'none', '#304969', 1)) +
      d(t + n * 0.8, o - 32, 26, 54, '#0a1623', 0, '#7899ae') +
      d(t + n * 0.8 - 3, o - 36, 32, 5, '#102031', 0, '#89a8c2') +
      a(`M${t} 878V${$}L${f} ${o}L${t + e} ${$}V878Z`, 'url(#hbss-block)', '#80a0b6', 2) +
      a(
        `M${t - 22} ${$ + 8}L${f} ${o - 14}l${e * 0.5 + 22} ${e * 0.48 + 22}l-9 8L${f} ${o}L${t - 13} ${$ + 16}Z`,
        '#071421',
        '#a5c1d1',
        2.3,
      ) +
      a(`M${t} ${$ + 103}h${n + 17}v9H${t}ZM${t + e} ${$}v243`, '#091323', '#5d7892', 1.6) +
      v(f, $ - 42, 16, 16, '#081728', 1) +
      a(`M${f - 17} ${$ - 42}a17 17 0 1 1 34 0a17 17 0 1 1 -34 0h34m-17 -17v34`, 'none', '#6d89a3', 1.4) +
      L(t + e * 0.5 - c / 2, $ + 10, c, !1, !0) +
      L(t + (n + e - c) / 2, $ + 10, c, !1) +
      L(t + (n + e - c) / 2, $ + 133, c * 0.9, !1) +
      d(t + e * 0.5 - c * 0.3, $ + 120, c * 0.6, 122, '#081321', 0, '#415d76') +
      v(t + e * 0.5 + c * 0.17, $ + 164, 2.3, 2.3, '#7c8ca4')
    )
  }
  function N() {
    const n = p ? Math.max(0.02, Math.min(0.29, 0.5 - 345 / r)) : 0.09
    return (
      H(26, -35, r * n, 850, p ? 350 : 134, '#06111c') +
      H(27, r * (1 - n * 0.85), r + 42, 858, p ? 326 : 114, '#06111c') +
      a(`M-100 785Q${r * 0.32} 811 ${r * 0.55} 788T${r + 200} 759V1100H-100Z`, '#040c15') +
      H(62, -140, r + 60, 901, 164, '#040b14')
    )
  }
  x.setAttribute('viewBox', `0 0 ${r} 900`)
  const O = _(),
    R = I(),
    S = p ? K() : J(),
    { x: G, y: P, w: T } = q
  x.innerHTML = `${B()}<g>${O}</g><g>${R}</g>
    <g>${S}
      <g transform="translate(${G} ${P}) scale(${T / 1e3})">
        ${d(-500, -312.5, 1e3, 625, '#ffae50')}
        ${a('M-153 -313V313M153 -313V313M-500 -170H500', 'none', '#653a24', 21)}
        ${a('M-488 -312v624m975 0v-624', 'none', '#ffe59d', 21)}
        ${v(0, 0, 1270, 1040, 'url(#hbss-glow)', 0.66)}
        ${d(-500, -312.5, 1e3, 625, 'none', 1, '#ffdd91')}
      </g>
    </g>
    <g>${N()}${d(-150, 640, r + 300, 270, 'url(#hbss-inkFade)')}</g>`
  const j = Array.from(x.children).slice(1)
  return (n) => {
    const t = Z(n),
      $ = Math.pow(Math.max(r, 1440) / T, t),
      e = 1 - (1 - Z(n / 0.65)) / $,
      c = r / 2,
      o = 450
    ;[0.035, 0.35, 1, 1.57].forEach((f, s) => {
      const l = 1 - (1 - 1 / $) * f
      if (l < 0.02 || (s === 3 && $ > 1.57)) {
        j[s].style.display = 'none'
        return
      }
      const b = 1 / l,
        h = c - b * (c + (G - c) * e * f),
        k = o - b * (o + (P - o) * e * f)
      j[s].setAttribute('transform', `matrix(${b} 0 0 ${b} ${h} ${k})`)
    }),
      j[3].setAttribute('opacity', 1 - Z(n / 0.18))
  }
}
