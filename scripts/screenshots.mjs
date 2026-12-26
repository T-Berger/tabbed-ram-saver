/* global chrome, document */
import { chromium, expect } from '@playwright/test'
import { resolve } from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'

// Capture the unpacked build in a clean profile using only disposable tabs.
const dir = resolve('dist')
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 380, height: 600 },
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
})
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const examples = new Map([
    ['https://guide.test/trains', 'Night trains across Europe'],
    ['https://recipes.test/lemon', 'Lemon and ricotta pasta'],
    ['https://guide.test/lisbon', 'A weekend in Lisbon'],
    ['https://library.test/books', 'Reading list'],
    ['https://studio.test/sketches', 'Sketchbook gallery'],
  ])
  await context.route(/^https?:/, (route) => {
    const title = examples.get(route.request().url()) ?? 'Example'
    return route.fulfill({ contentType: 'text/html', body: '<title>' + title + '</title>' })
  })
  const popup = context.pages()[0]
  await popup.goto('chrome-extension://' + new URL(worker.url()).host + '/popup.html')
  const main = popup.getByRole('main')
  const capture = async (name) => {
    await popup.mouse.move(0, 0)
    await popup.evaluate(() => document.fonts.ready)
    await main.screenshot({
      path: resolve(process.argv[2] ?? 'docs', name + '.png'),
      animations: 'disabled',
    })
  }
  await expect(popup.getByText('1 tab in this window')).toBeVisible()
  await capture('empty')
  for (const url of examples.keys()) {
    const page = await context.newPage()
    await page.goto(url)
  }
  await popup.bringToFront()
  await popup.evaluate(async () => {
    for (let i = 0; i < 4; i++) {
      await chrome.tabs.create({ active: false, pinned: i === 0, url: 'https://example.test/' + i })
    }
  })
  await expect
    .poll(() =>
      popup.evaluate(async () => (await chrome.tabs.query({ status: 'complete' })).length),
    )
    .toBe(10)
  await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: false, pinned: false })
    for (const tab of tabs.slice(0, 5)) await chrome.tabs.discard(tab.id)
  })
  await expect(popup.getByRole('button', { name: 'Sleep 3 tabs' })).toBeEnabled()
  await popup.getByRole('button', { name: /View sleeping tabs/ }).click()
  await expect(popup.getByRole('listitem')).toHaveCount(5)
  await capture('sleeping-tabs')
  await popup.emulateMedia({ colorScheme: 'dark' })
  await capture('sleeping-tabs-dark')
  await popup.keyboard.press('Escape')
  await popup.emulateMedia({ colorScheme: 'light' })
  await popup.getByLabel('Then sleep grouped tabs').selectOption('1')
  await capture('group-sleep-prompt')
  await popup.getByRole('button', { name: 'Group then sleep', exact: true }).click()
  await expect
    .poll(() => popup.evaluate(async () => (await chrome.tabGroups.query({})).length))
    .toBe(2)
  await popup.reload()
  await expect(popup.getByLabel('Then sleep grouped tabs')).toHaveValue('1')
  await expect(popup.getByRole('button', { name: 'Sleep 3 tabs' })).toBeEnabled()
  await capture('group-sleep')
  await popup.emulateMedia({ colorScheme: 'dark' })
  await capture('group-sleep-dark')
  await popup.emulateMedia({ colorScheme: 'light' })
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  await expect(popup.getByLabel('Then sleep grouped tabs')).toHaveValue('0')
  const toggle = popup.getByRole('switch', { name: 'Auto-sleep' })
  await toggle.click()
  await expect(popup.getByRole('dialog')).toBeVisible()
  await capture('confirm')
  await popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true }).click()
  await expect(toggle).toBeChecked()
  await popup.reload()
  await expect(popup.getByRole('button', { name: 'Sleep 3 tabs' })).toBeEnabled()
  await capture('popup')
  await popup.emulateMedia({ colorScheme: 'dark' })
  await capture('dark')
  await popup.getByRole('button', { name: /Keep awake/ }).click()
  const field = popup.getByRole('textbox')
  for (const name of ['office.test', 'mail.example.test']) {
    await field.fill(name)
    await popup.getByRole('button', { name: 'Add site' }).click()
    await expect(popup.getByRole('button', { name: 'Remove ' + name })).toBeEnabled()
  }
  await field.fill('calendar.example.test')
  await capture('sites')
} finally {
  await context.close()
}
