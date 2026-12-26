import { chromium, expect, test as base, type Page, type Worker } from '@playwright/test'
import { resolve } from 'node:path'

const test = base.extend<{ extension: { popup: Page; worker: Worker } }>({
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

async function openTab(page: Page, url: string, pinned = false) {
  const id = await page.evaluate(async (opts) => (await chrome.tabs.create(opts)).id!, {
    url,
    pinned,
    active: false,
  })
  await expect
    .poll(() => page.evaluate(async (id) => (await chrome.tabs.get(id)).status, id))
    .toBe('complete')
  return id
}

function groupOf(page: Page, id: number) {
  return page.evaluate(async (id) => (await chrome.tabs.get(id)).groupId, id)
}

test('the toolbar popup fits and sleeps only eligible tabs, which reload on activation', async ({
  extension: { popup },
}) => {
  await openTab(popup, 'https://sleep.test/work')
  await openTab(popup, 'https://pinned.test/', true)
  const protectedId = await openTab(popup, 'https://protected.test/notes')
  const active = await openTab(popup, 'https://active.test/')
  const blocked = await openTab(popup, 'https://blocked.test/')
  await popup.evaluate(async (id) => chrome.tabs.update(id, { autoDiscardable: false }), blocked)
  await popup.getByRole('button', { name: /Keep awake/ }).click()
  await popup.getByRole('textbox').fill('https://PROTECTED.test/notes')
  await popup.getByRole('button', { name: 'Add site' }).click()
  await popup.reload()
  await expect(popup.getByText('1 protected site')).toBeVisible()

  await popup.evaluate(async (id) => {
    await chrome.tabs.update(id, { active: true })
    await chrome.action.openPopup()
  }, active)
  await expect
    .poll(() =>
      popup.evaluate(() => {
        const [view] = chrome.extension.getViews({ type: 'popup' })
        return view?.document.body.innerText
      }),
    )
    .toContain('Sleep 1 tab')
  const size = await popup.evaluate(() => {
    const view = chrome.extension.getViews({ type: 'popup' })[0]!
    const body = view.document.body
    const button = Array.from(body.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Sleep 1 tab'),
    )!
    button.click()
    return { width: view.innerWidth, overflow: body.scrollWidth > view.innerWidth }
  })
  expect(size).toEqual({ width: 380, overflow: false })
  await expect
    .poll(() =>
      popup.evaluate(async () => (await chrome.tabs.query({ discarded: true })).map((t) => t.url)),
    )
    .toEqual(['https://sleep.test/work'])
  expect(
    await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, protectedId),
  ).toBe(false)
  const id = await popup.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ discarded: true })
    await chrome.tabs.update(tab!.id!, { active: true })
    return tab!.id!
  })
  await expect
    .poll(() =>
      popup.evaluate(async (id) => {
        const t = await chrome.tabs.get(id)
        return [t.active, t.discarded, t.status, t.url]
      }, id),
    )
    .toEqual([true, false, 'complete', 'https://sleep.test/work'])
  await popup.bringToFront()
  await popup.getByRole('button', { name: /Keep awake/ }).click()
  await popup.getByRole('button', { name: 'Remove protected.test' }).click()
  await popup.getByRole('button', { name: 'Back' }).click()
  await expect(popup.getByText('Add sites to skip')).toBeVisible()
})

test('groups by exact URL or website within one window, preserving user groups', async ({
  extension: { popup },
}) => {
  const one = await openTab(popup, 'https://docs.test/a?x=1')
  const copy = await openTab(popup, 'https://docs.test/a?x=1')
  const other = await openTab(popup, 'https://docs.test/a?x=2')
  const pinned = await openTab(popup, 'https://docs.test/a?x=1', true)
  const user = await openTab(popup, 'https://docs.test/a?x=1')
  const saved = await popup.evaluate(async (id) => {
    const groupId = await chrome.tabs.group({ tabIds: id })
    await chrome.tabGroups.update(groupId, { title: 'Research', color: 'pink' })
    return groupId
  }, user)
  const secondWindow = await popup.evaluate(
    async () =>
      (await chrome.windows.create({
        focused: false,
        url: ['https://docs.test/a?x=1', 'https://docs.test/a?x=1'],
      }))!.id!,
  )
  const mode = popup.getByRole('combobox', { name: 'Group tabs by' })
  await mode.selectOption('page')
  await popup.reload()
  await expect(mode).toHaveValue('page')
  await expect(popup.getByRole('button', { name: 'Group by URL' })).toBeVisible()
  const group = popup.getByRole('button', { name: /Group by (site|URL)/ })
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  const id = await groupOf(popup, one)
  expect(id).toBeGreaterThanOrEqual(0)
  expect(await groupOf(popup, copy)).toBe(id)
  expect(await groupOf(popup, other)).toBe(-1)
  await mode.selectOption('site')
  await expect(group).toHaveAccessibleName('Group by site')
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('1 tab grouped.')
  expect(await groupOf(popup, other)).toBe(id)
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('No new matches in this window.')
  expect(await groupOf(popup, user)).toBe(saved)
  expect(await groupOf(popup, pinned)).toBe(-1)
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), saved)).toMatchObject({
    title: 'Research',
    color: 'pink',
  })
  expect(
    await popup.evaluate((windowId) => chrome.tabGroups.query({ windowId }), secondWindow),
  ).toEqual([])
})

test('auto-group follows new matches, honors renames and leaves unrelated groups alone', async ({
  extension: { popup },
}) => {
  const first = await openTab(popup, 'https://mail.test/one')
  const toggle = popup.getByRole('switch', { name: 'Auto-group' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await popup.reload()
  await expect(toggle).toBeChecked()
  const second = await openTab(popup, 'https://mail.test/two')
  await expect.poll(() => groupOf(popup, first)).toBeGreaterThanOrEqual(0)
  const group = await groupOf(popup, first)
  expect(await groupOf(popup, second)).toBe(group)
  const third = await openTab(popup, 'https://mail.test/three')
  await expect.poll(() => groupOf(popup, third)).toBe(group)
  await popup.evaluate((id) => chrome.tabGroups.update(id, { title: 'My group' }), group)
  const fourth = await openTab(popup, 'https://mail.test/four')
  await popup.getByRole('button', { name: /Group by (site|URL)/ }).click()
  await expect(popup.getByRole('status')).toHaveText('No new matches in this window.')
  expect(await groupOf(popup, fourth)).toBe(-1)
  await toggle.click()
  await openTab(popup, 'https://mail.test/five')
  expect(await groupOf(popup, fourth)).toBe(-1)
})

test('a remaining group member navigating to another site cannot attract matches', async ({
  extension: { popup },
}) => {
  const first = await openTab(popup, 'https://start.test/a')
  const second = await openTab(popup, 'https://start.test/b')
  const group = popup.getByRole('button', { name: /Group by (site|URL)/ })
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  await popup.evaluate(
    async ({ first, second }) => {
      await chrome.tabs.remove(first)
      await chrome.tabs.update(second, { url: 'https://moved.test/a' })
    },
    { first, second },
  )
  await expect
    .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).url, second))
    .toBe('https://moved.test/a')
  const other = await openTab(popup, 'https://moved.test/b')
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('No new matches in this window.')
  expect(await groupOf(popup, other)).toBe(-1)
})

test('saved automation switches control the alarm, which waits for the full idle delay', async ({
  extension: { popup, worker },
}) => {
  const alarm = 'check-idle-tabs'
  const toggle = popup.getByRole('switch', { name: 'Auto-sleep' })
  const readAlarm = () => popup.evaluate((name) => chrome.alarms.get(name), alarm)
  const enable = async () => {
    await toggle.click()
    const confirm = popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true })
    await expect(confirm).toBeVisible()
    await expect.poll(readAlarm).toBeUndefined()
    await confirm.click()
    await expect(toggle).toBeChecked()
    await expect.poll(readAlarm).toMatchObject({ periodInMinutes: 1 })
  }
  await expect(toggle).not.toBeChecked()
  await expect.poll(readAlarm).toBeUndefined()
  await enable()
  await popup.reload()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect.poll(readAlarm).toBeUndefined()
  await popup.getByLabel('Idle time').selectOption('5')
  await popup.reload()
  await expect(toggle).not.toBeChecked()
  await expect(popup.getByLabel('Idle time')).toHaveValue('5')
  await enable()
  const id = await openTab(popup, 'https://idle.test/')
  const tick = () =>
    popup.evaluate((name) => chrome.alarms.create(name, { when: Date.now() + 100 }), alarm)
  await tick()
  await expect
    .poll(() =>
      popup.evaluate(async (id) => {
        const { idleSince } = await chrome.storage.session.get<{
          idleSince: Record<number, number>
        }>('idleSince')
        return idleSince?.[id]
      }, id),
    )
    .toBeGreaterThan(0)
  expect(await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, id)).toBe(false)
  // Advance only this disposable worker's clock, leaving Chrome's real tab APIs in use.
  await worker.evaluate(() => {
    const now = Date.now()
    Date.now = () => now + 5 * 60_000
  })
  await tick()
  await expect
    .poll(() =>
      popup.evaluate(async () => (await chrome.tabs.query({ discarded: true })).map((t) => t.url)),
    )
    .toEqual(['https://idle.test/'])
})

test('sleeping tabs group without reloading and other windows are untouched', async ({
  extension: { popup },
}) => {
  await openTab(popup, 'https://library.test/book')
  await openTab(popup, 'https://library.test/book')
  await openTab(popup, 'https://library.test/list')
  const elsewhere = await popup.evaluate(async () => {
    const window = await chrome.windows.create({
      focused: false,
      url: ['https://library.test/book', 'https://library.test/book'],
    })
    return window!.id!
  })
  await expect
    .poll(() =>
      popup.evaluate(
        async (windowId) => (await chrome.tabs.query({ windowId, status: 'complete' })).length,
        elsewhere,
      ),
    )
    .toBe(2)
  await popup.getByRole('button', { name: 'Sleep 3 tabs' }).click()
  await expect(popup.getByRole('status')).toHaveText('3 tabs put to sleep.')
  await popup.getByLabel('Group tabs by').selectOption('page')
  await popup.getByRole('button', { name: /Group by (site|URL)/ }).click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  const matches = await popup.evaluate(async () =>
    chrome.tabs.query({ currentWindow: true, discarded: true }),
  )
  expect(matches).toHaveLength(3)
  const [book, copy] = matches.filter((t) => t.url === 'https://library.test/book')
  expect(book?.groupId).toBeGreaterThanOrEqual(0)
  expect(copy?.groupId).toEqual(book?.groupId)
  expect(matches.find((t) => t.url === 'https://library.test/list')?.groupId).toBe(-1)
  expect(
    await popup.evaluate(
      async (windowId) =>
        (await chrome.tabs.query({ windowId })).map((t) => [t.groupId, t.discarded]),
      elsewhere,
    ),
  ).toEqual([
    [-1, false],
    [-1, false],
  ])
})

test('several pages loading together form just one group for each site', async ({
  extension: { popup },
}) => {
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  await expect(popup.getByRole('status')).toHaveText('New matches will group as pages load.')
  const ids = await Promise.all(
    Array.from({ length: 10 }, (_, i) => openTab(popup, 'https://site' + (i % 2) + '.test/' + i)),
  )
  await expect
    .poll(async () => {
      const groups = await Promise.all(ids.map((id) => groupOf(popup, id)))
      return [
        groups.every((id) => id >= 0),
        new Set(groups).size,
        groups.every((id, i) => id === groups[i % 2]),
      ]
    })
    .toEqual([true, 2, true])
})

test('both themes fit the popup, preserve the sleep warning and support keyboard navigation', async ({
  extension: { popup },
}) => {
  await popup.setViewportSize({ width: 380, height: 600 })
  const checkFit = async () => {
    const size = await popup.getByRole('main').evaluate((main) => ({
      width: document.documentElement.scrollWidth,
      height: main.scrollHeight,
    }))
    expect(size.width).toBeLessThanOrEqual(380)
    expect(size.height).toBeLessThanOrEqual(600)
  }
  const keepAwake = popup.getByRole('button', { name: /Keep awake/ })
  const website = popup.getByRole('textbox', { name: 'Website' })
  for (const colorScheme of ['light', 'dark'] as const) {
    await popup.emulateMedia({ colorScheme })
    const url = 'https://' + colorScheme + '.test/page'
    await openTab(popup, url)
    await openTab(popup, url)
    await popup.getByRole('button', { name: /Group by (site|URL)/ }).click()
    await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
    await expect(popup.getByText(/Save edits/)).toBeVisible()
    await checkFit()
    await keepAwake.click()
    await expect(website).toBeFocused()
    await checkFit()
    await website.press('Escape')
    await expect(keepAwake).toBeFocused()
  }
})

test('Keep awake preserves port 443 and skips the suggested HTTP site in both sleep modes', async ({
  extension: { popup, worker },
}) => {
  const url = 'http://nonstandard.test:443/work'
  await popup
    .context()
    .route(url, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Nonstandard HTTP</title>' }),
    )
  const active = await openTab(popup, url)
  await popup.evaluate(async (id) => {
    await chrome.tabs.update(id, { active: true })
    await chrome.action.openPopup()
  }, active)
  await expect
    .poll(() =>
      popup.evaluate(
        () => chrome.extension.getViews({ type: 'popup' })[0]?.document.body.innerText,
      ),
    )
    .toContain('2 tabs in this window')
  await popup.evaluate(() => {
    const { document } = chrome.extension.getViews({ type: 'popup' })[0]!
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent.includes('Keep awake'))!
      .click()
  })
  await expect
    .poll(() =>
      popup.evaluate(
        () =>
          chrome.extension.getViews({ type: 'popup' })[0]?.document.querySelector('input')?.value,
      ),
    )
    .toBe('nonstandard.test:443')
  await popup.evaluate(() => {
    const { document } = chrome.extension.getViews({ type: 'popup' })[0]!
    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  })
  await expect
    .poll(() =>
      popup.evaluate(async () => {
        const { preferences } = await chrome.storage.local.get<{
          preferences?: { protectedHosts: string[] }
        }>('preferences')
        return preferences?.protectedHosts
      }),
    )
    .toEqual(['nonstandard.test:443'])

  await popup.bringToFront()
  await popup.reload()
  await expect(popup.getByText('1 protected site')).toBeVisible()
  await openTab(popup, 'https://control.test/manual')
  await popup.getByRole('button', { name: 'Sleep 1 tab' }).click()
  await expect(popup.getByRole('status')).toHaveText('1 tab put to sleep.')
  await popup.getByRole('switch', { name: 'Auto-sleep' }).click()
  await popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true }).click()
  const automatic = await openTab(popup, 'https://control.test/automatic')
  await ageTabs(popup, worker, [active, automatic])
  await popup.evaluate(() => chrome.alarms.create('check-idle-tabs', { when: Date.now() + 100 }))
  // Chrome can replace a tab on discard. Check the URLs of both controls
  // and ensure the protected page retains its original tab id.
  await expect
    .poll(() =>
      popup.evaluate(async () =>
        (await chrome.tabs.query({ discarded: true })).map((tab) => tab.url).sort(),
      ),
    )
    .toEqual(['https://control.test/automatic', 'https://control.test/manual'])
  await popup.getByRole('button', { name: 'Group by site' }).click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  expect(await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, active)).toBe(
    false,
  )
})

test('fresh install leaves drafts alone and the warning lets users protect a site before enabling', async ({
  extension: { popup, worker },
}) => {
  const page = await popup.context().newPage()
  await page.goto('https://draft.test/notes')
  await page.setContent('<div contenteditable>Draft</div><textarea>Notes</textarea>')
  await popup.bringToFront()
  const toggle = popup.getByRole('switch', { name: 'Auto-sleep' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  const dialog = popup.getByRole('dialog')
  await expect(dialog).toContainText('unsaved edits')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await dialog.getByRole('button', { name: 'Add sites to Keep awake' }).click()
  const field = popup.getByRole('textbox')
  await expect(field).toBeFocused()
  await field.fill('invalid site')
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(popup.getByRole('button', { name: 'Add site' })).toBeDisabled()
  await field.fill('draft.test')
  await field.press('Enter')
  await expect(popup.getByRole('button', { name: 'Remove draft.test' })).toBeEnabled()
  await field.press('Escape')
  await expect(toggle).not.toBeChecked()
  await expect(popup.getByRole('button', { name: 'Sleep now' })).toBeDisabled()
  await worker.evaluate(() => {
    const now = Date.now()
    Date.now = () => now + 31 * 60_000
  })
  expect(await popup.evaluate(() => chrome.alarms.get('check-idle-tabs'))).toBeUndefined()
  // Run a manual sleep with a control page. Protected editors must be untouched.
  await openTab(popup, 'https://control.test/')
  await popup.getByRole('button', { name: 'Sleep 1 tab' }).click()
  await expect(popup.getByRole('status')).toHaveText('1 tab put to sleep.')
  await expect(page.locator('[contenteditable]')).toHaveText('Draft')
  await expect(page.locator('textarea')).toHaveValue('Notes')
})

// Test the established worker's timer without waiting for a real idle interval.
async function ageTabs(popup: Page, worker: Worker, ids: number[], staleAlarm = false) {
  // Enabling a timer clears old idle times, then schedules the alarm.
  // Wait for that reset before seeding the disposable worker's clock.
  if (!staleAlarm) {
    await expect
      .poll(() => popup.evaluate(() => chrome.alarms.get('check-idle-tabs')))
      .toMatchObject({ periodInMinutes: 1 })
  }
  await popup.evaluate(async (ids) => {
    await chrome.storage.session.set({
      idleSince: Object.fromEntries(ids.map((id) => [id, Date.now() + 1000])),
    })
  }, ids)
  await worker.evaluate(() => {
    const now = Date.now()
    Date.now = () => now + 31 * 60_000
  })
}

for (const change of ['disable', 'restart', 'protect', 'manual protection'] as const) {
  test(
    'a change during sleep takes effect before the next request — ' + change,
    async ({ extension: { popup, worker } }) => {
      const manual = change === 'manual protection'
      const ids = await Promise.all(
        Array.from({ length: 10 }, (_, i) => openTab(popup, 'https://item.test/' + i)),
      )
      if (!manual) {
        await popup.getByRole('switch', { name: 'Auto-sleep' }).click()
        await popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true }).click()
        await expect(popup.getByRole('switch', { name: 'Auto-sleep' })).toBeChecked()
        await ageTabs(popup, worker, ids)
      }
      // Pause only the disposable worker after its first real Chrome discard.
      // Wait for a settings write before the next candidate is checked.
      await worker.evaluate((change) => {
        const discard = chrome.tabs.discard.bind(chrome.tabs)
        chrome.tabs.discard = (async (id: number) => {
          const result = await discard(id)
          chrome.tabs.discard = discard
          const { preferences: previous } = await chrome.storage.local.get<{
            preferences?: Record<string, unknown>
          }>('preferences')
          const patch =
            change === 'disable' || change === 'restart'
              ? { autoSleep: false }
              : { protectedHosts: ['item.test'] }
          await chrome.storage.local.set({
            preferences: {
              autoSleep: false,
              minutes: 30,
              mode: 'site',
              autoGroup: false,
              protectedHosts: [],
              ...previous,
              ...patch,
            },
          })
          if (change === 'restart') {
            await chrome.storage.local.set({ preferences: previous })
            await chrome.storage.session.set({ restarted: true })
          }
          return result
        }) as typeof chrome.tabs.discard
      }, change)
      if (manual) {
        await popup.getByRole('button', { name: 'Sleep 10 tabs' }).click()
        await expect(popup.getByRole('status')).toHaveText('1 tab put to sleep.')
      } else {
        await popup.evaluate(() =>
          chrome.alarms.create('check-idle-tabs', { when: Date.now() + 100 }),
        )
        if (change === 'disable')
          await expect(popup.getByRole('switch', { name: 'Auto-sleep' })).not.toBeChecked()
        else if (change === 'restart') {
          await expect
            .poll(() =>
              popup.evaluate(async () => (await chrome.storage.session.get('restarted')).restarted),
            )
            .toBe(true)
        } else await expect(popup.getByText('1 protected site')).toBeVisible()
        // Group requests run on the same queue, so this waits for the entire sweep.
        await popup.getByRole('button', { name: 'Group by site' }).click()
        await expect(popup.getByRole('status')).toHaveText('10 tabs grouped.')
        if (change === 'restart') {
          expect(await popup.evaluate(() => chrome.storage.session.get('idleSince'))).toEqual({})
          expect(await popup.evaluate(() => chrome.alarms.get('check-idle-tabs'))).toMatchObject({
            periodInMinutes: 1,
          })
        }
      }
      expect(
        await popup.evaluate(async () => (await chrome.tabs.query({ discarded: true })).length),
      ).toBe(1)
    },
  )
}

for (const failure of ['group update', 'session write'] as const) {
  test(
    'reports native grouping even when the ' + failure + ' fails',
    async ({ extension: { popup, worker } }) => {
      const first = await openTab(popup, 'https://details.test/first')
      const second = await openTab(popup, 'https://details.test/second')
      // Keep chrome.tabs.group real. Only fail the next stage in this disposable worker.
      await worker.evaluate((failure) => {
        if (failure === 'group update') {
          chrome.tabGroups.update = async () => {
            throw new Error('Simulated group update failure')
          }
        } else {
          const session = chrome.storage.session
          const write = session.set.bind(session)
          session.set = (async (items: Record<string, unknown>) => {
            if (Object.keys(items).some((key) => key.startsWith('tabbed-ram-saver-group-'))) {
              throw new Error('Simulated group metadata failure')
            }
            return write(items)
          }) as typeof session.set
        }
      }, failure)
      const group = popup.getByRole('button', { name: 'Group by site' })
      const status = popup.getByRole('status')
      await group.click()
      await expect(status).toHaveText('2 tabs grouped. Could not save group details for 2 tabs.')
      const id = await groupOf(popup, first)
      expect(id).toBeGreaterThanOrEqual(0)
      expect(await groupOf(popup, second)).toBe(id)

      // Without ownership metadata, a later action must leave the native group untouched.
      const third = await openTab(popup, 'https://details.test/third')
      await group.click()
      await expect(status).toHaveText('No new matches in this window.')
      expect(await groupOf(popup, first)).toBe(id)
      expect(await groupOf(popup, second)).toBe(id)
      expect(await groupOf(popup, third)).toBe(-1)
    },
  )
}

test('legacy automatic sleep requires a new opt-in and a stale alarm leaves an unprotected draft intact', async ({
  extension: { popup, worker },
}) => {
  const editor = await popup.context().newPage()
  await editor.goto('https://upgrade.test/editor')
  await editor.setContent('<div contenteditable>Unsaved draft</div><textarea>Notes</textarea>')
  await popup.bringToFront()
  const legacy = {
    autoSleep: true,
    minutes: 15,
    autoGroup: false,
    mode: 'page',
    protectedHosts: ['other.test'],
  }
  await popup.evaluate(async (preferences) => {
    await chrome.storage.local.set({ preferences, preferences$: { v: 1 } })
  }, legacy)
  await expect(popup.getByLabel('Idle time')).toHaveValue('15')
  const toggle = popup.getByRole('switch', { name: 'Auto-sleep' })
  await expect(toggle).not.toBeChecked()
  const id = await popup.evaluate(
    async () => (await chrome.tabs.query({ url: 'https://upgrade.test/*' }))[0]!.id!,
  )
  await ageTabs(popup, worker, [id], true)
  // A stale event from an older install must be harmless even before migration.
  await popup.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const seen = (alarm: chrome.alarms.Alarm) => {
          if (alarm.name === 'check-idle-tabs') {
            chrome.alarms.onAlarm.removeListener(seen)
            resolve()
          }
        }
        chrome.alarms.onAlarm.addListener(seen)
        void chrome.alarms.create('check-idle-tabs', { when: Date.now() + 100 })
      }),
  )
  await popup.getByRole('button', { name: 'Group by URL' }).click()
  await expect(popup.getByRole('status')).toHaveText('No new matches in this window.')
  await expect(editor.locator('[contenteditable]')).toHaveText('Unsaved draft')
  await expect(editor.locator('textarea')).toHaveValue('Notes')
  await popup.reload()
  await expect(toggle).not.toBeChecked()
  expect(
    await popup.evaluate(() => chrome.storage.local.get(['preferences', 'preferences$'])),
  ).toMatchObject({
    preferences: { ...legacy, autoSleep: false },
    preferences$: { v: 2 },
  })
  await popup.getByLabel('Idle time').selectOption('5')
  await popup.reload()
  await expect(popup.getByLabel('Idle time')).toHaveValue('5')
  await expect(toggle).not.toBeChecked()
  expect(await popup.evaluate(() => chrome.alarms.get('check-idle-tabs'))).toBeUndefined()
})

test('protection added while the final tab lookup is pending prevents a manual discard', async ({
  extension: { popup, worker },
}) => {
  const target = await openTab(popup, 'https://late.test/work')
  await worker.evaluate((id) => {
    const lookup = chrome.tabs.get.bind(chrome.tabs)
    chrome.tabs.get = (async (tabId: number) => {
      const tab = await lookup(tabId)
      if (tabId === id) {
        chrome.tabs.get = lookup
        const changed = new Promise<void>((resolve) => {
          const listener = (
            changes: Record<string, chrome.storage.StorageChange>,
            area: string,
          ) => {
            if (area === 'local' && changes.preferences) {
              chrome.storage.onChanged.removeListener(listener)
              resolve()
            }
          }
          chrome.storage.onChanged.addListener(listener)
        })
        await chrome.storage.local.set({
          preferences: {
            autoSleep: false,
            minutes: 30,
            autoGroup: false,
            mode: 'site',
            protectedHosts: ['late.test'],
          },
        })
        await changed
      }
      return tab
    }) as typeof chrome.tabs.get
  }, target)
  await popup.getByRole('button', { name: 'Sleep 1 tab' }).click()
  await expect(popup.getByRole('status')).toHaveText('No tabs ready for sleep.')
  expect(await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, target)).toBe(
    false,
  )
})

async function groupThenSleep(popup: Page, minutes = 1) {
  const delay = popup.getByLabel('Then sleep grouped tabs')
  await delay.selectOption(String(minutes))
  await popup.getByRole('button', { name: 'Group then sleep', exact: true }).click()
  await expect(delay).toHaveValue(String(minutes))
  await expect(popup.getByRole('switch', { name: 'Auto-group' })).toBeChecked()
  await expect(popup.getByRole('switch', { name: 'Auto-sleep' })).not.toBeChecked()
}

async function groupedTimers(popup: Page) {
  return popup.evaluate(async () => {
    const { idleSince } = await chrome.storage.session.get<{ idleSince?: Record<string, number> }>(
      'idleSince',
    )
    return Object.keys(idleSince ?? {})
      .map(Number)
      .sort((a, b) => a - b)
  })
}

async function checkAt(popup: Page, worker: Worker, time: number) {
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
  // The grouping action shares the worker queue. Waiting for its response
  // ensures the alarm has finished, including scans that skipped every tab.
  await popup.evaluate(async () => {
    const win = await chrome.windows.getCurrent()
    await chrome.runtime.sendMessage({ action: 'group', windowId: win.id })
  })
}

test('group then sleep times existing exact matches, leaves unrelated tabs awake and follows new matches', async ({
  extension: { popup, worker },
}) => {
  const one = await openTab(popup, 'https://docs.test/api?a=1')
  const copy = await openTab(popup, 'https://docs.test/api?a=1')
  const other = await openTab(popup, 'https://docs.test/api?a=2')
  await openTab(popup, 'https://docs.test/api?a=1', true)
  const personal = [
    await openTab(popup, 'https://own.test/'),
    await openTab(popup, 'https://own.test/'),
  ]
  const userGroup = await popup.evaluate(
    (ids) => chrome.tabs.group({ tabIds: ids }),
    personal as [number, number],
  )
  await popup.getByLabel('Group tabs by').selectOption('page')
  const delay = popup.getByLabel('Then sleep grouped tabs')
  await expect(delay).toHaveValue('0')
  await delay.selectOption('1')
  await expect(popup.getByRole('dialog')).toContainText('1 minute')
  await popup.getByRole('button', { name: 'Cancel' }).click()
  await expect(delay).toHaveValue('0')
  expect(await groupOf(popup, one)).toBe(-1)
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toEqual([one, copy].sort((a, b) => a - b))
  const id = await groupOf(popup, one)
  expect(id).toBeGreaterThanOrEqual(0)
  expect(await groupOf(popup, copy)).toBe(id)
  expect(await groupOf(popup, other)).toBe(-1)
  await popup.reload()
  await expect(delay).toHaveValue('1')
  const since = await popup.evaluate(
    async (id) =>
      (await chrome.storage.session.get<{ idleSince: Record<number, number> }>('idleSince'))
        .idleSince[id]!,
    one,
  )
  const asleep = () =>
    popup.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((t) => [t.url, t.groupId]),
    )
  await checkAt(popup, worker, since + 59_999)
  expect(await asleep()).toEqual([])
  await checkAt(popup, worker, since + 60_000)
  expect(await asleep()).toEqual([
    ['https://docs.test/api?a=1', id],
    ['https://docs.test/api?a=1', id],
  ])
  expect(await groupOf(popup, personal[0]!)).toBe(userGroup)

  const next = await openTab(popup, 'https://docs.test/api?a=1')
  await expect.poll(() => groupOf(popup, next)).toBe(id)
  await expect.poll(() => groupedTimers(popup)).toEqual([next])
  await checkAt(popup, worker, since + 90_000)
  expect(await asleep()).toHaveLength(2)
  await checkAt(popup, worker, since + 120_000)
  expect(await asleep()).toHaveLength(3)
  await delay.selectOption('0')
  await expect
    .poll(() => popup.evaluate(() => chrome.alarms.get('check-idle-tabs')))
    .toBeUndefined()
  await expect(popup.getByRole('switch', { name: 'Auto-group' })).toBeChecked()
})

test('group sleep respects exceptions and hands renamed, ungrouped and mismatched tabs back to the user', async ({
  extension: { popup, worker },
}) => {
  await popup.getByRole('button', { name: /Keep awake/ }).click()
  await popup.getByRole('textbox').fill('keep.test')
  await popup.getByRole('button', { name: 'Add site' }).click()
  await popup.getByRole('button', { name: 'Back' }).click()
  const renamed = await openTab(popup, 'https://rename.test/a')
  await openTab(popup, 'https://rename.test/b')
  const detached = await openTab(popup, 'https://detach.test/a')
  await openTab(popup, 'https://detach.test/b')
  const navigated = await openTab(popup, 'https://change.test/a')
  await openTab(popup, 'https://change.test/b')
  await openTab(popup, 'https://keep.test/a')
  await openTab(popup, 'https://keep.test/b')
  await openTab(popup, 'https://control.test/a')
  await openTab(popup, 'https://control.test/b')
  await groupThenSleep(popup)
  await expect.poll(async () => (await groupedTimers(popup)).length).toBe(8)
  const groupId = await groupOf(popup, renamed)
  await popup.evaluate(
    async ({ groupId, detached, navigated }) => {
      await chrome.tabGroups.update(groupId, { title: 'Personal' })
      await chrome.tabs.ungroup(detached)
      await chrome.tabs.update(navigated, { url: 'https://elsewhere.test/changed' })
    },
    { groupId, detached, navigated },
  )
  await expect
    .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).url, navigated))
    .toBe('https://elsewhere.test/changed')
  await checkAt(popup, worker, Date.now() + 65_000)
  expect(
    await popup.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((t) => t.url).sort(),
    ),
  ).toEqual(['https://control.test/a', 'https://control.test/b'])
})

test('switching sleep scope resets idle time and disabling Auto-group stops grouped sleep', async ({
  extension: { popup, worker },
}) => {
  const one = await openTab(popup, 'https://pair.test/a')
  const two = await openTab(popup, 'https://pair.test/b')
  const single = await openTab(popup, 'https://single.test/')
  const all = popup.getByRole('switch', { name: 'Auto-sleep' })
  await all.click()
  await popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true }).click()
  await ageTabs(popup, worker, [one, two, single])
  await groupThenSleep(popup, 60)
  await expect.poll(() => groupedTimers(popup)).toEqual([one, two].sort((a, b) => a - b))
  const since = await popup.evaluate(
    async (id) =>
      (await chrome.storage.session.get<{ idleSince: Record<number, number> }>('idleSince'))
        .idleSince[id]!,
    one,
  )
  expect(since).toBeGreaterThan(Date.now() + 30 * 60_000)
  await checkAt(popup, worker, since + 59 * 60_000)
  expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toEqual([])
  await all.click()
  await expect(popup.getByRole('dialog')).toContainText('includes ungrouped tabs')
  await popup.getByRole('button', { name: 'Cancel' }).click()
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  await expect(popup.getByLabel('Then sleep grouped tabs')).toHaveValue('0')
  await expect
    .poll(() => popup.evaluate(() => chrome.alarms.get('check-idle-tabs')))
    .toBeUndefined()
  await expect.poll(() => groupedTimers(popup)).toEqual([])
  await expect(all).not.toBeChecked()
})

for (const change of ['rename', 'close sibling'] as const) {
  test(
    'a group change during the final tab lookup prevents sleep — ' + change,
    async ({ extension: { popup, worker } }) => {
      const target = await openTab(popup, 'https://late.test/one')
      const sibling = await openTab(popup, 'https://late.test/two')
      await groupThenSleep(popup)
      await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
      const groupId = await groupOf(popup, target)
      // Keep the target's ID and group ID unchanged while its group loses eligibility.
      await worker.evaluate(
        ({ target, sibling, groupId, change }) => {
          const get = chrome.tabs.get.bind(chrome.tabs)
          chrome.tabs.get = (async (id: number) => {
            if (id === target) {
              chrome.tabs.get = get
              if (change === 'rename') await chrome.tabGroups.update(groupId, { title: 'Personal' })
              else await chrome.tabs.remove(sibling)
            }
            return get(id)
          }) as typeof chrome.tabs.get
        },
        { target, sibling, groupId, change },
      )
      await checkAt(popup, worker, Date.now() + 65_000)
      if (change === 'rename')
        expect(await popup.evaluate((id) => chrome.tabGroups.get(id), groupId)).toMatchObject({
          title: 'Personal',
        })
      else
        expect(
          await popup.evaluate((groupId) => chrome.tabs.query({ groupId }), groupId),
        ).toHaveLength(1)
      expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toEqual([])
    },
  )
}

test('rejoining the same group between checks restarts the full minute for both tabs', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://rejoin.test/one')
  await openTab(popup, 'https://rejoin.test/two')
  const start = Date.now() + 1_000
  const setTime = (time: number) =>
    worker.evaluate((time) => {
      Date.now = () => time
    }, time)
  await setTime(start)
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
  const groupId = await groupOf(popup, first)
  await setTime(start + 1_000)
  await popup.evaluate((id) => chrome.tabs.ungroup(id), first)
  expect(await groupOf(popup, first)).toBe(-1)
  await setTime(start + 59_000)
  await popup.evaluate(({ first, groupId }) => chrome.tabs.group({ groupId, tabIds: first }), {
    first,
    groupId,
  })
  const sleeping = () => popup.evaluate(() => chrome.tabs.query({ discarded: true }))
  await checkAt(popup, worker, start + 60_000)
  expect(await sleeping()).toHaveLength(0)
  await checkAt(popup, worker, start + 118_999)
  expect(await sleeping()).toHaveLength(0)
  await checkAt(popup, worker, start + 120_000)
  expect(await sleeping()).toHaveLength(2)
})

test('turning off Auto-group mid-batch stops new groups and keeps manual grouping available', async ({
  extension: { popup, worker },
}) => {
  for (const host of ['one', 'two', 'three']) {
    await openTab(popup, 'https://' + host + '.test/a')
    await openTab(popup, 'https://' + host + '.test/b')
  }
  await worker.evaluate(() => {
    const group = chrome.tabs.group.bind(chrome.tabs)
    chrome.tabs.group = (async (options: chrome.tabs.GroupOptions) => {
      chrome.tabs.group = group
      // Hold the first real grouping request until the worker sees the switch change.
      const disabled = new Promise<void>((resolve) => {
        function changed(changes: Record<string, chrome.storage.StorageChange>) {
          const prefs = changes.preferences?.newValue as { autoGroup: boolean } | undefined
          if (prefs?.autoGroup !== false) return
          chrome.storage.local.onChanged.removeListener(changed)
          resolve()
        }
        chrome.storage.local.onChanged.addListener(changed)
      })
      const id = await group(options)
      await disabled
      return id
    }) as typeof chrome.tabs.group
  })
  const groups = () => popup.evaluate(() => chrome.tabGroups.query({}))
  await groupThenSleep(popup)
  await expect.poll(groups).toHaveLength(1)
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  // The queued disable clears the alarm only after the grouping loop returns.
  await expect
    .poll(() => popup.evaluate(() => chrome.alarms.get('check-idle-tabs')))
    .toBeUndefined()
  expect(await groups()).toHaveLength(1)
  await popup.getByRole('button', { name: 'Group by site' }).click()
  await expect(popup.getByRole('status')).toHaveText('4 tabs grouped.')
  expect(await groups()).toHaveLength(3)
})

test('auto-discard stays off unless the user allows a specific background tab once', async ({
  extension: { popup, worker },
}) => {
  const active = await openTab(popup, 'https://blocked.test/current')
  const target = await openTab(popup, 'https://blocked.test/other')
  const others = [
    await openTab(popup, 'https://other.test/a'),
    await openTab(popup, 'https://other.test/b'),
  ]
  await popup.evaluate(
    async ({ active, ids }) => {
      for (const id of ids) await chrome.tabs.update(id, { autoDiscardable: false })
      await chrome.tabs.update(active, { active: true })
    },
    { active, ids: [active, target, ...others] },
  )
  await groupThenSleep(popup)
  const details = popup.getByRole('button', { name: 'Sleep details' })
  await details.click()
  const allow = popup.getByRole('button', { name: 'Allow once' })
  await expect(allow).toBeVisible()
  await expect(popup.getByRole('dialog')).toContainText('1 background tab in this group')
  const start = Date.now()
  await checkAt(popup, worker, start + 140_000)
  const discarded = () =>
    popup.evaluate(async () => (await chrome.tabs.query({ discarded: true })).map((t) => t.url))
  expect(await discarded()).toEqual([])
  expect(await groupedTimers(popup)).toEqual([])
  await allow.click()
  await expect.poll(() => groupedTimers(popup)).toEqual([target])
  await popup.getByRole('button', { name: 'Revoke exception' }).click()
  await expect.poll(() => groupedTimers(popup)).toEqual([])
  await checkAt(popup, worker, start + 210_000)
  expect(await discarded()).toEqual([])
  await allow.click()
  await expect.poll(() => groupedTimers(popup)).toEqual([target])
  await popup.getByRole('button', { name: 'Done' }).click()
  await expect(popup.getByRole('button', { name: 'Sleep now' })).toBeDisabled()
  await checkAt(popup, worker, start + 269_999)
  expect(await discarded()).toEqual([])
  expect(
    await popup.evaluate(async (id) => (await chrome.tabs.get(id)).autoDiscardable, target),
  ).toBe(false)
  await checkAt(popup, worker, start + 270_000)
  expect(await discarded()).toEqual(['https://blocked.test/other'])
  await expect
    .poll(() =>
      popup.evaluate(async () =>
        (await chrome.storage.session.getKeys()).filter((key) => key.startsWith('sleep-once-')),
      ),
    )
    .toEqual([])
  const protectedTabs = await popup.evaluate(
    async (ids) => Promise.all(ids.map(async (id) => (await chrome.tabs.get(id)).autoDiscardable)),
    [active, ...others],
  )
  expect(protectedTabs).toEqual([false, false, false])
})

test('leaving a group revokes its one-time permission even on immediate rejoin', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://once.test/current')
  const target = await openTab(popup, 'https://once.test/pending')
  await popup.evaluate(
    async ({ first, target }) => {
      await chrome.tabs.update(target, { autoDiscardable: false })
      await chrome.tabs.update(first, { active: true })
    },
    { first, target },
  )
  await groupThenSleep(popup)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  await popup.getByRole('button', { name: 'Allow once' }).click()
  await expect.poll(() => groupedTimers(popup)).toEqual([target])
  await popup.evaluate(async (id) => {
    const { groupId } = await chrome.tabs.get(id)
    await chrome.tabs.ungroup(id)
    await chrome.tabs.group({ groupId, tabIds: id })
  }, target)
  await expect.poll(() => groupedTimers(popup)).toEqual([])
  await checkAt(popup, worker, Date.now() + 180_000)
  expect(await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, target)).toBe(
    false,
  )
})

test('closing a discarded sibling by its replacement ID blocks a pending discard', async ({
  extension: { popup, worker },
}) => {
  await openTab(popup, 'https://replacement.test/first')
  const last = await openTab(popup, 'https://replacement.test/last')
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
  await worker.evaluate((last) => {
    const get = chrome.tabs.get.bind(chrome.tabs)
    chrome.tabs.get = (async (id: number) => {
      if (id === last) {
        const [sibling] = await chrome.tabs.query({ discarded: true })
        if (sibling?.id !== undefined) await chrome.tabs.remove(sibling.id)
      }
      return get(id)
    }) as typeof chrome.tabs.get
  }, last)
  await checkAt(popup, worker, Date.now() + 65_000)
  const remaining = await popup.evaluate(() =>
    chrome.tabs.query({ url: 'https://replacement.test/*' }),
  )
  expect(remaining).toMatchObject([{ id: last, discarded: false }])
})

test('a different page cannot inherit a pending one-time exception', async ({
  extension: { popup, worker },
}) => {
  const active = await openTab(popup, 'https://changed.test/current')
  const target = await openTab(popup, 'https://changed.test/first')
  await popup.evaluate(
    async ({ active, target }) => {
      await chrome.tabs.update(target, { autoDiscardable: false })
      await chrome.tabs.update(active, { active: true })
    },
    { active, target },
  )
  await groupThenSleep(popup)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const allow = popup.getByRole('button', { name: 'Allow once' })
  await expect(allow).toBeVisible()
  await popup.evaluate((target) => {
    const query = chrome.tabs.query.bind(chrome.tabs)
    chrome.tabs.query = (async (opts: chrome.tabs.QueryInfo) => {
      if (opts.groupId !== undefined) {
        chrome.tabs.query = query
        await chrome.tabs.update(target, { url: 'https://changed.test/second' })
      }
      return query(opts)
    }) as typeof chrome.tabs.query
  }, target)
  await allow.click()
  await expect(popup.getByRole('alert')).toBeVisible()
  await checkAt(popup, worker, Date.now() + 65_000)
  expect(await popup.evaluate((id) => chrome.tabs.get(id), target)).toMatchObject({
    url: 'https://changed.test/second',
    discarded: false,
    autoDiscardable: false,
  })
  expect(await groupedTimers(popup)).toEqual([])
})

test('the real one-minute alarm sleeps a newly grouped pair and leaves an unrelated tab awake', async ({
  extension: { popup },
}) => {
  // Exercise Chrome's own scheduling. A synthetic alarm or a clock override
  // would miss a timer that never starts when a new pair is grouped.
  test.setTimeout(120_000)
  await groupThenSleep(popup)
  await openTab(popup, 'https://other.test/')
  const first = await openTab(popup, 'https://clock.test/one')
  const start = Date.now()
  const second = await openTab(popup, 'https://clock.test/two')
  await expect.poll(() => groupedTimers(popup)).toEqual([first, second].sort((a, b) => a - b))
  const groupId = await groupOf(popup, first)
  expect(groupId).toBeGreaterThanOrEqual(0)
  expect(await groupOf(popup, second)).toBe(groupId)

  const sleeping = () =>
    popup.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((tab) => [tab.url, tab.groupId]),
    )
  await expect.poll(sleeping, { timeout: 95_000, intervals: [500] }).toEqual([
    ['https://clock.test/one', groupId],
    ['https://clock.test/two', groupId],
  ])
  expect(Date.now() - start).toBeGreaterThanOrEqual(60_000)
})

test('a tab moved into a personal group during the destination lookup stays there', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://one.test/a')
  const second = await openTab(popup, 'https://one.test/b')
  await popup.getByRole('button', { name: 'Group by site' }).click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  const managed = await groupOf(popup, first)
  const candidate = await openTab(popup, 'https://one.test/c')
  const other = await openTab(popup, 'https://private.test/')
  const personal = await popup.evaluate(async (id) => {
    const groupId = await chrome.tabs.group({ tabIds: id })
    await chrome.tabGroups.update(groupId, { title: 'Personal' })
    return groupId
  }, other)

  // Simulate the user moving the candidate during the destination lookup.
  await worker.evaluate(
    ({ managed, candidate, personal }) => {
      const get = chrome.tabGroups.get.bind(chrome.tabGroups)
      chrome.tabGroups.get = (async (id: number) => {
        if (id === managed) {
          chrome.tabGroups.get = get
          await chrome.tabs.group({ groupId: personal, tabIds: candidate })
        }
        return get(id)
      }) as typeof chrome.tabGroups.get
    },
    { managed, candidate, personal },
  )

  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toEqual([first, second].sort((a, b) => a - b))
  expect(await groupOf(popup, candidate)).toBe(personal)
  await checkAt(popup, worker, Date.now() + 65_000)
  expect(await popup.evaluate((id) => chrome.tabs.get(id), candidate)).toMatchObject({
    groupId: personal,
    discarded: false,
  })
})

test('renaming a new group before Chrome returns its ID prevents ownership and sleep', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://mine.test/a')
  const second = await openTab(popup, 'https://mine.test/b')
  await worker.evaluate(() => {
    const group = chrome.tabs.group.bind(chrome.tabs)
    chrome.tabs.group = (async (options: chrome.tabs.GroupOptions) => {
      chrome.tabs.group = group
      const id = await group(options)
      await chrome.tabGroups.update(id, { title: 'Personal' })
      return id
    }) as typeof chrome.tabs.group
  })
  await groupThenSleep(popup)
  await expect.poll(() => groupOf(popup, first)).toBeGreaterThanOrEqual(0)
  const id = await groupOf(popup, first)
  expect(await groupOf(popup, second)).toBe(id)
  // Both tabs are grouped, so checkAt's queue barrier has no new matches.
  await checkAt(popup, worker, Date.now() + 65_000)
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), id)).toMatchObject({
    title: 'Personal',
  })
  expect(await groupedTimers(popup)).toEqual([])
  expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toEqual([])
})

for (const mode of ['page', 'site'] as const) {
  test(
    mode === 'page'
      ? 'briefly losing an exact URL match during a queued scan restarts both timers'
      : 'same-site navigation keeps the matching sibling timer running',
    async ({ extension: { popup, worker } }) => {
      const url = 'https://pair.test/read'
      const first = await openTab(popup, url)
      await openTab(popup, url)
      await popup.getByLabel('Group tabs by').selectOption(mode)
      await groupThenSleep(popup)
      await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
      const start = Date.now()
      // Keep the worker queue busy while the fragment changes and changes back.
      // The next snapshot alone cannot tell that the pair stopped matching.
      await worker.evaluate(
        ({ first, url, start }) => {
          Date.now = () => start + 59_000
          const query = chrome.tabs.query.bind(chrome.tabs)
          chrome.tabs.query = (async (opts: chrome.tabs.QueryInfo) => {
            if (opts.windowId !== undefined) {
              chrome.tabs.query = query
              for (const destination of [url + '#other', url]) {
                await new Promise<void>((resolve, reject) => {
                  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
                    if (id !== first || change.url !== destination) return
                    chrome.tabs.onUpdated.removeListener(updated)
                    resolve()
                  }
                  chrome.tabs.onUpdated.addListener(updated)
                  void chrome.tabs.update(first, { url: destination }).catch(reject)
                })
              }
            }
            return query(opts)
          }) as typeof chrome.tabs.query
        },
        { first, url, start },
      )
      await popup
        .getByRole('button', { name: mode === 'page' ? 'Group by URL' : 'Group by site' })
        .click()
      await expect(popup.getByRole('status')).toHaveText('No new matches in this window.')
      await checkAt(popup, worker, start + 65_000)
      const sleeping = () => popup.evaluate(() => chrome.tabs.query({ discarded: true }))
      expect(await sleeping()).toHaveLength(mode === 'page' ? 0 : 1)
      expect(await popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, first)).toBe(
        false,
      )
      await checkAt(popup, worker, start + 125_000)
      expect(await sleeping()).toHaveLength(2)
    },
  )
}

test('collapsing a matching group during the destination lookup preserves grouping', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://collapse.test/one')
  await openTab(popup, 'https://collapse.test/two')
  const group = popup.getByRole('button', { name: 'Group by site' })
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  const id = await groupOf(popup, first)
  const next = await openTab(popup, 'https://collapse.test/three')
  await worker.evaluate(() => {
    const get = chrome.tabGroups.get.bind(chrome.tabGroups)
    chrome.tabGroups.get = (async (id: number) => {
      chrome.tabGroups.get = get
      await chrome.tabGroups.update(id, { collapsed: true })
      return get(id)
    }) as typeof chrome.tabGroups.get
  })
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('1 tab grouped.')
  expect(await groupOf(popup, next)).toBe(id)
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), id)).toMatchObject({
    collapsed: true,
  })
})

for (const trigger of ['on enable', 'on page load'] as const) {
  test(
    'automatic grouping ' + trigger + ' reports unsaved details only in the affected window',
    async ({ extension: { popup, worker } }) => {
      if (trigger === 'on page load') {
        await groupThenSleep(popup)
        // Let the initial scan finish before opening any candidate tabs.
        await expect
          .poll(() => popup.evaluate(() => chrome.storage.session.get('idleGroups')))
          .toEqual({ idleGroups: {} })
      }

      await worker.evaluate((trigger) => {
        if (trigger === 'on enable') {
          const session = chrome.storage.session
          const write = session.set.bind(session)
          session.set = (async (items: Record<string, unknown>) => {
            if (Object.keys(items).some((key) => key.startsWith('tabbed-ram-saver-group-')))
              throw new Error('Simulated group metadata failure')
            return write(items)
          }) as typeof session.set
        } else {
          chrome.tabGroups.update = async () => {
            throw new Error('Simulated group update failure')
          }
        }
      }, trigger)
      const first = await openTab(popup, 'https://warning.test/first')
      const second = await openTab(popup, 'https://warning.test/second')
      if (trigger === 'on enable') await groupThenSleep(popup)
      await expect.poll(() => groupOf(popup, first)).toBeGreaterThanOrEqual(0)
      expect(await groupOf(popup, second)).toBe(await groupOf(popup, first))

      const warning = 'Could not save group details for 2 tabs.'
      const details = popup.getByRole('button', { name: 'Sleep details' })
      const dialog = popup.getByRole('dialog')
      await details.click()
      await expect(dialog).toContainText(warning)
      await expect(dialog).toContainText('The grouped sleep timer skips these tabs.')

      const otherPage = popup.context().waitForEvent('page')
      await popup.evaluate(() =>
        chrome.windows.create({ focused: false, url: chrome.runtime.getURL('popup.html') }),
      )
      const other = await otherPage
      await expect(other.getByText('1 tab in this window')).toBeVisible()
      await other.getByRole('button', { name: 'Sleep details' }).click()
      await expect(other.getByRole('dialog')).toBeVisible()
      await expect(other.getByRole('dialog')).not.toContainText(warning)
      await other.close()

      await popup.reload()
      await details.click()
      await expect(dialog).toContainText(warning)
      expect(await groupedTimers(popup)).toEqual([])
      await checkAt(popup, worker, Date.now() + 65_000)
      expect(await groupedTimers(popup)).toEqual([])
      expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toEqual([])

      if (trigger === 'on enable') {
        // If a dismissal cannot be saved the popup must offer a retry.
        await worker.evaluate(() => {
          const session = chrome.storage.session
          const remove = session.remove.bind(session)
          session.remove = (async (keys: string | string[]) => {
            if (
              Array.isArray(keys) &&
              keys.some((key) => key.startsWith('automaticGroupWarning-'))
            ) {
              session.remove = remove
              throw new Error('Simulated dismissal failure')
            }
            return remove(keys)
          }) as typeof session.remove
        })
        await dialog.getByRole('button', { name: 'Dismiss warning' }).click()
        await expect(dialog.getByRole('alert')).toHaveText(
          'Could not dismiss this warning. Try again.',
        )
        await expect(dialog).toContainText(warning)
      }
      await dialog.getByRole('button', { name: 'Dismiss warning' }).click()
      await expect(dialog).not.toContainText(warning)
      await popup.reload()
      await expect(popup.getByText('3 tabs in this window')).toBeVisible()
      await details.click()
      await expect(dialog).toBeVisible()
      await expect(dialog).not.toContainText(warning)
    },
  )
}

test('the running worker reports an automatic grouping failure even if saving the warning fails', async ({
  extension: { popup, worker },
}) => {
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const write = session.set.bind(session)
    session.set = (async (items: Record<string, unknown>) => {
      if (
        Object.keys(items).some(
          (key) =>
            key.startsWith('tabbed-ram-saver-group-') || key.startsWith('automaticGroupWarning-'),
        )
      )
        throw new Error('Storage unavailable')
      return write(items)
    }) as typeof session.set
  })
  const first = await openTab(popup, 'https://warning.test/first')
  const second = await openTab(popup, 'https://warning.test/second')
  await groupThenSleep(popup)
  await expect(popup.getByText('Group details not saved')).toBeVisible()
  await popup.reload()
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const dialog = popup.getByRole('dialog')
  await expect(dialog).toContainText('Could not save group details for 2 tabs.')
  await popup.evaluate((id) => chrome.tabs.remove(id), second)
  await expect(dialog).toContainText('Could not save group details for 1 tab.')
  await popup.evaluate((id) => chrome.tabs.ungroup(id), first)
  await expect(dialog).not.toContainText('Could not save group details')
  await expect(popup.getByText('Group details not saved')).not.toBeVisible()
})
