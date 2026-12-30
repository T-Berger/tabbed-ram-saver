import { chromium, expect, test as base, type Page, type Worker } from '@playwright/test'
import { resolve } from 'node:path'

export const test = base.extend<{ extension: { popup: Page; worker: Worker } }>({
  extension: async ({ browserName }, runTest) => {
    const dir = resolve('dist')
    const browser = await chromium.launchPersistentContext('', {
      channel: browserName,
      headless: true,
      args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
    })
    try {
      const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent('serviceworker'))
      await browser.route(/^https:/, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<title>Test page</title><body>Awake</body>',
        }),
      )
      const popup = browser.pages()[0] ?? (await browser.newPage())
      await popup.goto('chrome-extension://' + new URL(worker.url()).host + '/popup.html')
      const name = 'Tabbed – RAM Saver'
      await expect(popup).toHaveTitle(name)
      await expect(popup.getByRole('heading', { name, exact: true })).toBeVisible()
      await runTest({ popup, worker })
    } finally {
      await browser.close()
    }
  },
})

export async function openTab(page: Page, url: string, pinned = false) {
  const id = await openBlankTab(page, pinned)
  await loadTab(page, id, url)
  return id
}

export async function openBlankTab(page: Page, pinned = false) {
  // Attach Playwright's routes before starting the background navigation.
  // Creating a tab directly at its URL can race the request interceptor.
  const ready = page.context().waitForEvent('page')
  const id = await page.evaluate(async (opts) => (await chrome.tabs.create(opts)).id!, {
    url: 'about:blank',
    pinned,
    active: false,
  })
  await ready
  return id
}

export async function loadTab(page: Page, id: number, url: string) {
  await page.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id, url })
  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const tab = await chrome.tabs.get(id)
          return [tab.url, tab.status]
        }, id),
      {
        timeout: 15_000,
      },
    )
    .toEqual([new URL(url).href, 'complete'])
}

export function groupOf(page: Page, id: number) {
  return page.evaluate(async (id) => (await chrome.tabs.get(id)).groupId, id)
}

export async function groupThenSleep(popup: Page, minutes = 1) {
  const delay = popup.getByLabel('Then sleep grouped tabs')
  await delay.selectOption(String(minutes))
  await popup.getByRole('button', { name: 'Group then sleep', exact: true }).click()
  await expect(delay).toHaveValue(String(minutes))
  await expect(popup.getByRole('switch', { name: 'Auto-group' })).toBeChecked()
  await expect(popup.getByRole('switch', { name: 'Auto-sleep' })).not.toBeChecked()
}

export async function groupedTimers(popup: Page) {
  return popup.evaluate(async () => {
    const { idleSince } = await chrome.storage.session.get<{ idleSince?: Record<string, number> }>(
      'idleSince',
    )
    return Object.keys(idleSince ?? {})
      .map(Number)
      .sort((a, b) => a - b)
  })
}

export async function checkAt(popup: Page, worker: Worker, time: number) {
  await worker.evaluate((time) => {
    Date.now = () => time
  }, time)
  await popup.evaluate(
    () =>
      new Promise<void>((resolve) => {
        function seen(alarm: chrome.alarms.Alarm) {
          if (alarm.name !== 'check-idle-tabs') return
          chrome.alarms.onAlarm.removeListener(seen)
          resolve()
        }
        chrome.alarms.onAlarm.addListener(seen)
        void chrome.alarms.create('check-idle-tabs', { when: Date.now() + 100 })
      }),
  )
  // Confirm the queued scan finished without starting an unrelated grouping action.
  await drainWorker(popup)
}

export async function drainWorker(popup: Page) {
  await popup.evaluate(async () => chrome.runtime.sendMessage({ action: 'groupWarnings' }))
}
