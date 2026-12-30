import { chromium, expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test('popup text, icons and keyboard focus stay legible in both themes', async () => {
  const dir = resolve('dist')
  const browser = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  })
  try {
    const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent('serviceworker'))
    const popup = browser.pages()[0] ?? (await browser.newPage())
    await browser.route('https://example.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Example</title>' }),
    )
    for (const colorScheme of ['light', 'dark'] as const) {
      await popup.emulateMedia({ colorScheme })
      await popup.goto('chrome-extension://' + new URL(worker.url()).host + '/popup.html')
      await expect(popup.getByLabel('Group tabs by')).toBeVisible()
      await popup.keyboard.press('Tab')

      async function check(
        selector: string,
        property: 'color' | 'stroke' | 'outlineColor',
        minimum: number,
      ) {
        const ratios = await popup.locator(selector).evaluateAll((nodes, property) => {
          // Composite each solid surface and foreground in Chromium, including alpha.
          const pixel = new OffscreenCanvas(1, 1).getContext('2d')!
          function paint(color: string) {
            pixel.fillStyle = color
            pixel.fillRect(0, 0, 1, 1)
          }
          function luminance() {
            const [r, g, b] = Array.from(pixel.getImageData(0, 0, 1, 1).data, (channel) => {
              const c = channel / 255
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
            })
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
          }
          return nodes.map((node) => {
            const style = getComputedStyle(node)
            if (property === 'outlineColor' && style.outlineStyle === 'none') return 0
            const layers = []
            let layer: Element | null = property === 'outlineColor' ? node.parentElement : node
            while (layer) {
              layers.unshift(getComputedStyle(layer).backgroundColor)
              layer = layer.parentElement
            }
            pixel.reset()
            layers.forEach(paint)
            const surface = luminance()
            pixel.globalAlpha = Number(style.opacity)
            paint(style[property])
            const ink = luminance()
            return (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05)
          })
        }, property)
        const label = colorScheme + ' ' + selector + ' ' + property
        expect(ratios.length, label).toBeGreaterThan(0)
        expect.soft(Math.min(...ratios), label).toBeGreaterThanOrEqual(minimum)
      }
      await check('.rule h2, .choice select, .then-sleep label, #save-edits, footer', 'color', 4.5)
      await check('.quick button:disabled', 'color', 4.5)
      await check('.rule svg, .then-sleep svg, .quick svg', 'stroke', 3)
      await check(':focus-visible', 'outlineColor', 3)

      const tabId = await popup.evaluate(
        async () => (await chrome.tabs.create({ active: false, url: 'https://example.test/' })).id!,
      )
      await expect(popup.getByRole('button', { name: 'Sleep 1 tab' })).toBeEnabled({
        timeout: 15_000,
      })
      await check('.quick button:enabled', 'color', 4.5)
      await check('.quick button:enabled svg', 'stroke', 3)
      await popup.evaluate((id) => chrome.tabs.remove(id), tabId)
    }
  } finally {
    await browser.close()
  }
})
