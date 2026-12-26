import { chromium } from '@playwright/test'
import { readFile } from 'node:fs/promises'

// Render our vector mark at each requested size, without a remote icon service.
const mark = await readFile('src/assets/mark.svg', 'utf8')
const browser = await chromium.launch({ channel: 'chromium' })
try {
  const page = await browser.newPage()
  await page.setContent(
    '<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>' + mark,
  )
  for (const size of [16, 32, 48, 128]) {
    await page.setViewportSize({ width: size, height: size })
    if (size === 128) {
      // The Web Store's square artwork occupies 96px with a 16px clear margin.
      await page.addStyleTag({ content: 'svg{width:96px;height:96px;margin:16px}' })
    }
    await page.screenshot({ path: 'public/icon/' + size + '.png', omitBackground: true })
  }
} finally {
  await browser.close()
}
