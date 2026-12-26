/* global document */
import { chromium } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'

// Reproduce the store artwork offline with the same mark and disposable
// product screenshots used in the README. Run from the project directory.
const dest = resolve('store/artwork')
await mkdir(dest, { recursive: true })
const icon = await readFile('src/assets/mark.svg', 'utf8')
const shots = [
  [
    '01-group',
    'group-sleep',
    'Group tabs.',
    'Free up RAM.',
    'Group by website or exact URL. Put idle tabs to sleep after as little as a minute.',
  ],
  [
    '02-list',
    'sleeping-tabs',
    'See which tabs',
    'are asleep.',
    'Search by title or website. Choose Wake to reload the tab you need.',
  ],
  [
    '03-protect',
    'sites',
    'Choose what',
    'stays awake.',
    'Exclude your inbox and calendar. Add any website to Keep awake.',
  ],
]

// A wider version of the popup's indigo lake at dusk, with a drifting
// starfield and a reflection directly below the mark on the promo tiles.
function landscape(w, h, variation, promo) {
  let seed = 121 + variation
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  const sky = ['#191743', '#101740', '#211845'][variation]
  const middle = ['#5148b5', '#3556a3', '#694aa9'][variation]
  const glow = ['#f5b5cd', '#9ce6f9', '#f9bca6'][variation]
  const cx = w * (promo ? 0.5 : 0.458)
  const base = h * 0.829
  const scene = []
  const times = (n, cb) => {
    for (let i = 0; i < n; i++) cb(i)
  }
  const point = (x, y) => [Math.round(x), Math.round(y)].join(' ')
  times(Math.round((w * h) / 3700), (i) => {
    const x = w * random()
    const y = h * random() * 0.72
    if (!promo && ((x < 640 && y > 45 && y < 527) || (x > 692 && x < 1198 && y > 52 && y < 731)))
      return
    if (promo && Math.abs(x - cx) < h * 0.23 && y > h * 0.14 && y < h * 0.6) return
    const scale = (0.25 + random() * 0.72) * Math.min(1, h / 500 + 0.12)
    const opacity = 0.32 + random() * 0.65
    scene.push(
      i % 11 === 0
        ? `<use href="#spark" transform="translate(${point(x, y)}) scale(${scale})" opacity="${opacity}" />`
        : `<circle cx="${x}" cy="${y}" r="${2.1 * scale}" fill="#f3eaff" opacity="${opacity}"/>`,
    )
  })
  const sparkle = (x, y, s) =>
    scene.push(`<use href="#spark" transform="translate(${point(x, y)}) scale(${s})"/>`)
  if (promo) {
    const r = h * 0.23
    for (const [x, y, s] of [
      [-1.42, -0.45, 0.017],
      [1.21, 0.36, 0.021],
      [-1.03, 1, 0.012],
      [1.47, -0.74, 0.01],
    ]) {
      sparkle(cx + r * x, h * 0.37 + r * y, (h * s) / 6)
    }
  } else {
    sparkle(675, 157, 1.18)
    sparkle(565, 100, 0.7)
    sparkle(623, 526, 1.4)
    sparkle(1228, 241, 0.83)
  }
  // The cutout ridgelines alternate between sharper violet peaks and dark
  // tree-covered slopes. The shoreline leaves open water in the middle.
  const path = (d, fill) => scene.push(`<path d="${d}" fill="${fill}"/>`)
  for (const [color, top, depth] of [
    ['#7564bf', 0.61, 0],
    ['#51469e', 0.68, 0.24],
    ['#342f7b', 0.72, 0.49],
  ]) {
    let d = 'M0 ' + base
    times(29, (i) => {
      const x = (w * i) / 28
      const centreDip = Math.max(0, 1 - Math.abs(x - cx) / (w * 0.365))
      const y =
        h * (top + (0.812 - top) * centreDip + random() * 0.057 + depth * (random() - 0.5) * 0.045)
      d += ' L' + point(x, Math.min(base, y))
    })
    path(d + ' L' + point(w, base) + 'Z', color)
  }
  path(`M0 ${base}H${w}V${h}H0Z`, 'url(#lake)')
  times(72, (i) => {
    const distance = i / 72
    const x = cx + (random() - 0.5) * h * (0.15 + distance * 0.21)
    const y = base + h * distance * 0.16
    const span = h * (0.01 + 0.071 * random())
    scene.push(
      `<path d="M${point(x - span / 2, y)}h${span}" stroke="#fff4e7" stroke-width="${Math.max(0.7, h * 0.0036)}" opacity="${0.12 + random() * 0.62}" stroke-linecap="round"/>`,
    )
  })
  for (const side of [0, 1]) {
    const corner = side ? w : 0
    const offset = side ? -1 : 1
    const span = side ? w - cx : cx
    for (const [color, rise, extent, n] of [
      ['#272565', 0.74, 0.87, 53],
      ['#181946', 0.81, 0.71, 30],
      ['#0e1030', 0.904, 0.51, 18],
    ]) {
      const shore = []
      const edge = span * extent
      const season = random() * 3
      times(n + 1, (i) => {
        const fraction = i / n
        const x = corner + offset * edge * fraction
        const y =
          h *
          (rise +
            (0.33 * (1 - extent) + 0.84 - rise) * fraction +
            0.009 * Math.sin(fraction * 11 + season))
        shore.push([x, y])
        const tall = Math.max(0.028, (1 - fraction) * 0.173) * (1.55 - extent)
        const height =
          h * (0.028 + random() * tall * 1.65) * (1 - 0.7 * fraction) * (promo || side ? 1 : 0.86)
        const width = height * (0.84 + random() * 0.37)
        scene.push(
          `<use href="#pine" fill="${color}" transform="translate(${point(x, y + height * 0.15)}) scale(${width / 100} ${height / 100})"/>`,
        )
      })
      path(
        'M' +
          shore.map((p) => point(...p)).join(' L') +
          ' L' +
          point(corner + offset * edge * 0.49, h) +
          ' L' +
          point(corner, h) +
          'Z',
        color,
      )
    }
  }
  return `<svg width="${w}" height="${h}" style="position:absolute;inset:0">
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stop-color="${sky}"/><stop offset=".52" stop-color="${middle}"/><stop offset=".78" stop-color="${glow}"/>
      </linearGradient>
      <radialGradient id="spill" cx="${cx / w}" cy=".6" r=".55">
        <stop stop-color="#f6dbff" stop-opacity=".48"/><stop offset="1" stop-color="#918aff" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="shade" x2=".75" y2=".3">
        <stop stop-color="${sky}"/><stop offset=".45" stop-color="${sky}" stop-opacity=".88"/><stop offset=".9" stop-color="${sky}" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="lake" x2="0" y2="1">
        <stop stop-color="#beb1fc"/><stop offset=".4" stop-color="#7265cb"/><stop offset="1" stop-color="#40398d"/>
      </linearGradient>
      <path id="pine" d="M0 -100L-10 -69L-6 -71L-15 -51L-10 -53L-20 -31L-13 -35L-25 -9L-3 -14L-3 0L3 0L3 -14L25 -9L13 -35L20 -31L10 -53L15 -51L6 -71L10 -69Z"/>
      <path id="spark" fill="#fff5df" d="M0 -8Q.8 -.8 6.5 0Q.8 .8 0 8Q-.8 .8 -6.5 0Q-.8 -.8 0 -8Z"/>
    </defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    <rect width="100%" height="100%" fill="url(#spill)"/>
    ${!promo ? '<rect width="100%" height="100%" fill="url(#shade)"/>' : ''}
    ${scene.join('')}
  </svg>`
}

const browser = await chromium.launch({ channel: 'chromium' })
try {
  const page = await browser.newPage()
  async function render(name, width, height, index, body = '') {
    await page.setViewportSize({ width, height })
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;background:#191743;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif}
      .brand{position:absolute;left:86px;top:94px;display:flex;align-items:center;font-size:33px;letter-spacing:-1.3px;font-weight:720}
      .brand svg{width:53px;height:53px;margin-right:15px}
      .brand span{margin-left:14px;color:#ddd9ff;letter-spacing:-.4px;font-size:25px;font-weight:480}
      main{position:absolute;left:86px;top:207px;width:580px}
      h1{font-size:76px;font-weight:710;letter-spacing:-1.6px;line-height:1.04;margin:0}
      h1 em{font-style:normal;color:#e3ddff}
      p{font-size:27px;font-weight:440;letter-spacing:-.13px;line-height:1.35;color:#f1eeff;max-width:502px;margin:32px 0 0}
      .product{position:absolute;left:709px;top:0;width:472px;height:100%;display:flex;align-items:center}
      .product img{width:100%;border-radius:20px;box-shadow:0 40px 70px -18px #0909289c,0 8px 26px #14184533,0 0 0 1px #e4d8ff47}
      .badge{position:absolute;inset:0;display:grid;place-items:center;transform:translateY(-13%)}
      .badge svg{width:40vh;height:40vh;filter:drop-shadow(0 1.8vh 3.2vh #15094688) drop-shadow(0 0 8vh #f2daff88)}
    </style>
    ${landscape(width, height, index, !body)}
    ${body || '<div class="badge">' + icon + '</div>'}`)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((img) => img.decode()))
    })
    const bounds = await page.locator('main,.product img').evaluateAll((nodes) =>
      nodes.map((el) => {
        const { top, right, bottom } = el.getBoundingClientRect()
        return [top, right, bottom]
      }),
    )
    if (body) {
      assert(
        bounds[0][2] < 567 && bounds[1][0] > 30 && bounds[1][2] < height - 30,
        JSON.stringify(bounds),
      )
    }
    const png = await page.screenshot({ path: resolve(dest, name + '.png') })
    assert.equal(png.readUInt32BE(16), width)
    assert.equal(png.readUInt32BE(20), height)
    assert.equal(png[25], 2, 'Opaque truecolor PNG required')
  }
  for (const [index, [name, source, line1, line2, desc]] of shots.entries()) {
    const data = (await readFile('docs/' + source + '.png')).toString('base64')
    await render(
      name,
      1280,
      800,
      index,
      `<div class="brand">${icon}Tabbed<span>RAM Saver</span></div>
      <main><h1>${line1}<br><em>${line2}</em></h1><p>${desc}</p></main>
      <div class="product"><img src="data:image/png;base64,${data}"></div>`,
    )
  }
  await render('promo', 440, 280, 0)
  await render('marquee', 1400, 560, 0)
} finally {
  await browser.close()
}
