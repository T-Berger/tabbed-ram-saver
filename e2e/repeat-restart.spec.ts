import { chromium, expect, type BrowserContext, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkAt, drainWorker, groupedTimers, groupThenSleep, openTab, test } from './fixtures'

async function launch(profile: string, restore = false) {
  const dir = resolve('dist')
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + dir,
      '--load-extension=' + dir,
      ...(restore ? ['--restore-last-session'] : []),
    ],
  })
}

async function openPopup(context: BrowserContext) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const popup = await context.newPage()
  await popup.goto(new URL('/popup.html', worker.url()).href)
  await drainWorker(popup)
  return popup
}

async function reloadExtension(page: Page) {
  const context = page.context()
  const ready = context.waitForEvent('serviceworker')
  // Chrome closes open extension pages on reload, including this review.
  await page
    .evaluate(() => chrome.runtime.reload())
    .catch((error) => {
      if (!page.isClosed()) throw error
    })
  await ready
  return openPopup(context)
}

async function enableReload(context: BrowserContext) {
  // A command-line unpacked extension cannot reload without developer mode.
  // This is the disposable test profile, never a user's browser.
  const settings = await context.newPage()
  await settings.goto('chrome://extensions/')
  const toggle = settings.getByRole('switch', { name: 'Developer mode' })
  if (!(await toggle.isChecked())) await toggle.click()
  await expect(toggle).toBeChecked()
  await settings.close()
}

test('replacing an unapproved sibling preserves only the approved tab on reload', async ({
  extension: { popup },
}) => {
  await enableReload(popup.context())
  const first = await openTab(popup, 'https://pair.test/first')
  const other = await openTab(popup, 'https://pair.test/other')
  const approved = await popup.evaluate(
    async ({ first, other }) => {
      const group = await chrome.tabs.group({ tabIds: [first, other] })
      await chrome.tabGroups.update(group, { title: 'pair.test' })
      await chrome.tabs.update(first, { autoDiscardable: false })
      return (await chrome.tabs.discard(first))!.id!
    },
    { first, other },
  )
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  const url = new URL('existing-groups.html', popup.url()).href
  await review.goto(url)
  await review.getByRole('button', { name: 'Enable repeat sleep' }).click()
  await expect(review.getByText('Repeat sleep enabled for 1 tab')).toBeVisible()
  await review.close()
  const replacement = await popup.evaluate(
    async (id) => (await chrome.tabs.discard(id))!.id!,
    other,
  )
  expect(replacement).not.toBe(other)
  await drainWorker(popup)
  const reloaded = await reloadExtension(popup)
  await reloaded.goto(url)
  await expect(reloaded.getByText('Repeat sleep enabled for 1 tab')).toBeVisible()
  const ids = await reloaded.evaluate(async () =>
    Object.keys((await chrome.storage.session.get('repeatSleepTabs')).repeatSleepTabs ?? {}),
  )
  expect(ids).toEqual([String(approved)])
})

async function prepare(context: BrowserContext, host: string) {
  await enableReload(context)
  const popup = await openPopup(context)
  const first = await openTab(popup, 'http://' + host + '/first')
  const second = await openTab(popup, 'http://' + host + '/second')
  const original = await popup.evaluate(
    async ({ first, second, host }) => {
      // A user-owned website group must remain independent of auto-group ownership.
      const groupId = await chrome.tabs.group({ tabIds: [first, second] })
      await chrome.tabGroups.update(groupId, { title: host, color: 'pink' })
      for (const id of [first, second]) await chrome.tabs.update(id, { autoDiscardable: false })
      const a = await chrome.tabs.discard(first)
      const b = await chrome.tabs.discard(second)
      if (!a?.discarded || !b?.discarded) throw new Error('Test tabs did not sleep')
      return a.id!
    },
    { first, second, host },
  )
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await context.newPage()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByRole('button', { name: 'Enable repeat sleep' }).click()
  await expect(review.getByText('Repeat sleep enabled for 2 tabs')).toBeVisible()
  // IP literals and their ports must remain fully visible.
  await expect(review.getByRole('button', { name: /Shorten/ })).toHaveCount(0)
  await review.close()
  return { popup, original }
}

async function checkStaggeredDeadlines(popup: Page, groupId: number) {
  const ids = await popup.evaluate(
    async (groupId) => (await chrome.tabs.query({ groupId })).map((tab) => tab.id!),
    groupId,
  )
  expect(ids).toHaveLength(2)
  async function activate(id: number) {
    await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), id)
    await expect
      .poll(() => popup.evaluate((id) => chrome.tabs.get(id), id))
      .toMatchObject({ active: true, discarded: false, status: 'complete' })
    await expect.poll(() => groupedTimers(popup)).not.toContain(id)
  }
  await activate(ids[0]!)
  const firstLeft = Date.now()
  await activate(ids[1]!)
  await expect.poll(() => groupedTimers(popup)).toContain(ids[0]!)
  // Give the second tab a distinct deadline within Chrome's 30-second alarm interval.
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  const secondLeft = Date.now()
  await popup.bringToFront()
  await expect.poll(() => groupedTimers(popup)).toHaveLength(2)

  // Time the actual Chrome replacement events, without modifying the worker's clock.
  const slept = await popup.evaluate(
    ({ ids, deadline }) =>
      new Promise<number[]>((resolve) => {
        const times = [0, 0]
        function finish() {
          clearTimeout(timeout)
          chrome.tabs.onReplaced.removeListener(replaced)
          resolve(times)
        }
        function replaced(_added: number, removed: number) {
          const index = ids.indexOf(removed)
          if (index >= 0) times[index] = Date.now()
          if (times.every(Boolean)) finish()
        }
        const timeout = window.setTimeout(finish, deadline - Date.now())
        chrome.tabs.onReplaced.addListener(replaced)
      }),
    { ids, deadline: secondLeft + 75_000 },
  )
  for (const [index, left] of [firstLeft, secondLeft].entries()) {
    expect(slept[index], 'expected each restored tab to be discarded').toBeGreaterThan(0)
    expect(slept[index]! - left).toBeGreaterThanOrEqual(60_000)
    expect(slept[index]! - left).toBeLessThanOrEqual(75_000)
  }
  expect(
    await popup.evaluate((groupId) => chrome.tabs.query({ groupId, discarded: true }), groupId),
  ).toHaveLength(2)
}

for (const restart of [
  'extension reload',
  'browser restart',
  'browser restart with staggered real alarms',
] as const) {
  test('repeat sleep resumes without another click after ' + restart, async () => {
    const staggered = restart === 'browser restart with staggered real alarms'
    if (staggered) test.setTimeout(110_000)
    const profile = await mkdtemp(join(tmpdir(), 'tabbed-restart-'))
    // Chromium restores pages before Playwright can install a route handler.
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<title>Disposable page</title>Awake')
    })
    let context: BrowserContext | undefined
    try {
      await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing local server')
      const host = '127.0.0.1:' + address.port
      context = await launch(profile)
      const initial = await prepare(context, host)
      let popup: Page
      if (restart !== 'extension reload') {
        await context.close()
        context = await launch(profile, true)
        popup = await openPopup(context)
      } else {
        popup = await reloadExtension(initial.popup)
      }

      const reviewUrl = new URL('existing-groups.html', popup.url()).href
      await popup.goto(reviewUrl)
      await expect(popup.getByText('Repeat sleep enabled for 2 tabs')).toBeVisible()
      await expect(popup.getByText('Remembered for restarts')).toBeVisible()
      const target = await popup.evaluate(
        async (url) => (await chrome.tabs.query({})).find((t) => t.url === url),
        'http://' + host + '/first',
      )
      expect(target?.groupId).toBeGreaterThanOrEqual(0)
      const id = target!.id!
      if (restart !== 'extension reload') expect(id).not.toBe(initial.original)
      else expect(target).toMatchObject({ discarded: true, autoDiscardable: false })
      if (staggered) return await checkStaggeredDeadlines(popup, target!.groupId)

      // Restored pages may already be loaded. An activation must still reset the delay.
      await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), id)
      await expect
        .poll(() => popup.evaluate((id) => chrome.tabs.get(id), id))
        .toMatchObject({ active: true, discarded: false, status: 'complete' })
      await expect.poll(() => groupedTimers(popup)).not.toContain(id)
      const beforeLeave = Date.now()
      await popup.bringToFront()
      await expect.poll(() => groupedTimers(popup)).toContain(id)
      const since = await popup.evaluate(
        async (id) =>
          (await chrome.storage.session.get<{ idleSince: Record<number, number> }>('idleSince'))
            .idleSince[id]!,
        id,
      )
      expect(since).toBeGreaterThanOrEqual(beforeLeave)
      const worker = context.serviceWorkers()[0]!
      await checkAt(popup, worker, since + 59_999)
      expect(await popup.evaluate((id) => chrome.tabs.get(id), id)).toMatchObject({
        active: false,
        discarded: false,
      })
      await checkAt(popup, worker, since + 60_000)
      expect(
        await popup.evaluate(
          async (url) => (await chrome.tabs.query({})).find((t) => t.url === url),
          target!.url,
        ),
      ).toMatchObject({ discarded: true, autoDiscardable: target!.autoDiscardable })

      await popup.getByRole('button', { name: 'Stop repeat sleep' }).click()
      await expect(popup.getByRole('button', { name: 'Enable repeat sleep' })).toBeVisible()
      popup = await reloadExtension(popup)
      await popup.goto(reviewUrl)
      await expect(popup.getByRole('button', { name: 'Enable repeat sleep' })).toBeVisible()
      await expect(popup.getByRole('button', { name: 'Stop repeat sleep' })).toHaveCount(0)
      expect(await groupedTimers(popup)).toEqual([])
    } finally {
      await context?.close()
      server.close()
      await rm(profile, { recursive: true, force: true })
    }
  })
}

for (const stage of ['last lookup', 'discard'] as const) {
  test(
    'manual sleep cannot transfer approval across a rejoin during ' + stage,
    async ({ extension: { popup, worker } }) => {
      const target = await openTab(popup, 'https://manual.test/page')
      const other = await openTab(popup, 'https://manual.test/sibling')
      const group = await popup.evaluate(
        async ({ target, other }) => {
          const group = await chrome.tabs.group({ tabIds: [target, other] })
          await chrome.tabGroups.update(group, { title: 'manual.test', color: 'pink' })
          return group
        },
        { target, other },
      )
      await groupThenSleep(popup)
      await drainWorker(popup)
      // A restart may re-enable auto-discard on an approved tab. Only that
      // approved tab is included in this manual request.
      const request = await popup.evaluate(
        async ({ target, group }) => {
          const tab = await chrome.tabs.get(target)
          if (!tab.autoDiscardable) throw new Error('Expected normal Chrome discard setting')
          await chrome.storage.session.set({
            repeatSleepTabs: {
              [target]: {
                host: 'manual.test',
                title: 'manual.test',
                group,
                window: tab.windowId,
                color: 'pink',
                autoDiscardable: true,
              },
            },
          })
          return {
            action: 'sleep',
            windowId: tab.windowId,
            targets: [{ id: target, url: tab.url, lastAccessed: tab.lastAccessed }],
          }
        },
        { target, group },
      )
      await worker.evaluate(
        ({ target, group, stage }) => {
          async function rejoin() {
            await chrome.tabs.ungroup(target)
            await chrome.tabs.group({ groupId: group, tabIds: target })
          }
          if (stage === 'last lookup') {
            const get = chrome.tabs.get.bind(chrome.tabs)
            chrome.tabs.get = (async (id: number) => {
              const current = await get(id)
              if (id === target) {
                chrome.tabs.get = get
                await rejoin()
              }
              return current
            }) as typeof chrome.tabs.get
          } else {
            const discard = chrome.tabs.discard.bind(chrome.tabs)
            chrome.tabs.discard = (async (id: number) => {
              if (id === target) {
                chrome.tabs.discard = discard
                await rejoin()
              }
              return discard(id)
            }) as typeof chrome.tabs.discard
          }
        },
        { target, group, stage },
      )
      const result = await popup.evaluate((request) => chrome.runtime.sendMessage(request), request)
      await drainWorker(popup)
      const entries = await popup.evaluate(
        async () => (await chrome.storage.session.get('repeatSleepTabs')).repeatSleepTabs,
      )
      expect(entries).toEqual({})
      expect(result).toMatchObject({ changed: stage === 'last lookup' ? 0 : 1, failed: 0 })
    },
  )
}
