import { expect, type Page } from '@playwright/test'
import { openTab, test } from './fixtures'

function toolbar(popup: Page, windowId?: number) {
  return popup.evaluate(async (windowId) => {
    const [active] = await chrome.tabs.query({
      active: true,
      ...(windowId === undefined ? { currentWindow: true } : { windowId }),
    })
    const target = { tabId: active!.id! }
    return {
      badge: await chrome.action.getBadgeText(target),
      title: await chrome.action.getTitle(target),
    }
  }, windowId)
}

test('the toolbar and searchable list follow a real discard, wake, and close', async ({
  extension: { popup },
}) => {
  const view = popup.getByRole('button', { name: /View sleeping tabs/ })
  await expect(view).toContainText('0 tabs asleep')
  await view.click()
  const dialog = popup.getByRole('dialog', { name: 'Sleeping tabs' })
  await expect(dialog).toContainText('No tabs are asleep in this window.')
  await popup.keyboard.press('Escape')
  await expect(view).toBeFocused()
  await popup
    .context()
    .route('https://docs.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Project notes</title>' }),
    )
  // Navigate after Playwright attaches so the title comes from the test page.
  const docs = await popup.context().newPage()
  await docs.goto('https://docs.test/path?private=123#draft')
  await expect(docs).toHaveTitle('Project notes')
  await popup.bringToFront()
  await openTab(popup, 'https://calendar.test/week')
  await openTab(popup, 'https://pinned.test/', true)
  await popup.getByRole('button', { name: 'Sleep 2 tabs' }).click()
  await expect
    .poll(() => toolbar(popup))
    .toMatchObject({ badge: '2', title: expect.stringContaining('2 tabs asleep') })
  await expect(view).toContainText('2 tabs asleep')
  await view.click()
  const rows = dialog.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(dialog).not.toContainText('private=123')
  await expect(dialog).not.toContainText('pinned.test')
  const search = dialog.getByRole('searchbox')
  await search.fill('CALENDAR.test')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('calendar.test')
  await search.fill('none')
  await expect(dialog).toContainText('No sleeping tabs match')
  await search.fill('project NOTES')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('docs.test')
  await rows.getByRole('button', { name: /Wake/ }).click()
  await expect
    .poll(() =>
      popup.evaluate(async () =>
        (await chrome.tabs.query({ currentWindow: true, active: true })).map((t) => [
          t.url,
          t.discarded,
          t.status,
        ]),
      ),
    )
    .toEqual([['https://docs.test/path?private=123#draft', false, 'complete']])
  await expect
    .poll(() => toolbar(popup))
    .toMatchObject({ badge: '1', title: expect.stringContaining('1 tab asleep') })
  await popup.bringToFront()
  await search.clear()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('calendar.test')
  await popup.evaluate(async () => {
    const [remaining] = await chrome.tabs.query({ currentWindow: true, discarded: true })
    await chrome.tabs.remove(remaining!.id!)
  })
  await expect.poll(async () => (await toolbar(popup)).badge).toBe('')
  await expect(dialog).toContainText('No tabs are asleep')
  await dialog.getByRole('button', { name: 'Close list' }).click()
  await expect(view).toContainText('0 tabs asleep')
})

test('moving an externally discarded tab between windows updates both badges and the open list', async ({
  extension: { popup },
}) => {
  const second = await popup.evaluate(
    async () => (await chrome.windows.create({ focused: false, url: 'https://second.test/' }))!.id!,
  )
  const id = await openTab(popup, 'https://external.test/')
  const asleep = await popup.evaluate(async (id) => (await chrome.tabs.discard(id))!.id!, id)
  const badges = async () => [(await toolbar(popup)).badge, (await toolbar(popup, second)).badge]
  await expect.poll(badges).toEqual(['1', ''])
  await popup.getByRole('button', { name: /View sleeping tabs/ }).click()
  const list = popup.getByRole('dialog', { name: 'Sleeping tabs' })
  await expect(list).toContainText('external.test')
  await popup.evaluate(
    async ({ asleep, second }) => chrome.tabs.move(asleep, { windowId: second, index: -1 }),
    { asleep, second },
  )
  await expect.poll(badges).toEqual(['', '1'])
  await expect(list).toContainText('No tabs are asleep')
  await expect(list).not.toContainText('external.test')
  // An unfocused window can leave even its selected tab unloaded.
  await popup.evaluate(async (id) => chrome.windows.update(id, { focused: true }), second)
  await popup.evaluate(async (id) => chrome.tabs.update(id, { active: true }), asleep)
  await expect
    .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, asleep))
    .toBe(false)
  await expect.poll(badges).toEqual(['', ''])
})

test('many duplicate titles remain distinguishable and scroll inside the toolbar popup', async ({
  extension: { popup },
}) => {
  await popup.setViewportSize({ width: 380, height: 540 })
  await popup.context().route('https://long.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>' + 'X'.repeat(250) + '</title>',
    }),
  )
  for (let i = 0; i < 9; i++) {
    const page = await popup.context().newPage()
    await page.goto('https://long.test/' + i)
  }
  await popup.bringToFront()
  await popup.getByRole('button', { name: 'Sleep 9 tabs' }).click()
  await expect.poll(async () => (await toolbar(popup)).badge).toBe('9')
  await popup.getByRole('button', { name: /View sleeping tabs/ }).click()
  const list = popup.getByRole('list')
  await expect(list.getByRole('listitem')).toHaveCount(9)
  await expect(list.getByText('X'.repeat(250))).toHaveCount(9)
  await expect(list.getByText('Tab 2', { exact: true })).toHaveCount(1)
  await expect(list.getByText('Tab 10', { exact: true })).toHaveCount(1)
  for (const colorScheme of ['light', 'dark'] as const) {
    await popup.emulateMedia({ colorScheme })
    expect(
      await list.evaluate((ul) => [
        ul.scrollWidth <= ul.clientWidth,
        ul.scrollHeight > ul.clientHeight,
        ul.getBoundingClientRect().bottom <= window.innerHeight,
      ]),
    ).toEqual([true, true, true])
  }
  await list.getByRole('button').last().click()
  await expect.poll(async () => (await toolbar(popup)).badge).toBe('8')
})

test('a URL used as a title stays out of the list and the tooltip', async ({
  extension: { popup },
}) => {
  const url = 'https://untitled.test/page?private=123#draft'
  await popup
    .context()
    .route('https://untitled.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>' + url + '</title>' }),
    )
  const page = await popup.context().newPage()
  await page.goto(url)
  await expect(page).toHaveTitle(url)
  await popup.bringToFront()
  await popup.getByRole('button', { name: 'Sleep 1 tab' }).click()
  await popup.getByRole('button', { name: /View sleeping tabs/ }).click()
  const row = popup.getByRole('listitem')
  await expect(row).toContainText('untitled.test')
  await expect(row).not.toContainText('private=123')
  await expect(row.getByRole('button')).toHaveAttribute('title', 'Untitled tab')
})

test('continuous title updates cannot starve the sleeping list refresh', async ({
  extension: { popup },
}) => {
  const id = await openTab(popup, 'https://background.test/')
  await expect(popup.getByRole('button', { name: 'Sleep 1 tab' })).toBeEnabled()
  const view = popup.getByRole('button', { name: /View sleeping tabs/ })
  await view.click()
  const list = popup.getByRole('dialog', { name: 'Sleeping tabs' })
  await expect(list).toContainText('No tabs are asleep')
  const interval = await popup.evaluate(() => {
    let count = 0
    return window.setInterval(() => {
      document.title = 'Updating ' + ++count
    }, 10)
  })
  try {
    await expect(popup).toHaveTitle(/Updating \d{2,}/)
    await popup.evaluate((id) => chrome.tabs.discard(id), id)
    await expect(list).toContainText('background.test')
    await expect(view).toContainText('1 tab asleep')
    await expect.poll(async () => (await toolbar(popup)).badge).toBe('1')
  } finally {
    await popup.evaluate((timer) => window.clearInterval(timer), interval)
  }
})

test('manual sleep skips new tabs and changed pages absent from the preview', async ({
  extension: { popup },
}) => {
  await openTab(popup, 'https://unchanged.test/')
  const changed = await openTab(popup, 'https://changed.test/first')
  const sleep = popup.getByRole('button', { name: 'Sleep 2 tabs' })
  await expect(sleep).toBeEnabled()
  // Hold just the popup's preview at the initial snapshot. The worker must
  // still query the actual tabs and narrow its request to the original pages.
  await popup.evaluate(async () => {
    const query = chrome.tabs.query.bind(chrome.tabs)
    const preview = await query({ currentWindow: true, windowType: 'normal' })
    chrome.tabs.query = (async (opts: chrome.tabs.QueryInfo) =>
      opts.currentWindow && opts.windowType === 'normal'
        ? preview
        : query(opts)) as typeof chrome.tabs.query
  })
  const fresh = await openTab(popup, 'https://new.test/')
  await popup.evaluate(
    (id) => chrome.tabs.update(id, { url: 'https://changed.test/second' }),
    changed,
  )
  await expect
    .poll(() => popup.evaluate((id) => chrome.tabs.get(id), changed))
    .toMatchObject({ url: 'https://changed.test/second', status: 'complete' })
  await sleep.click()
  await expect(popup.getByText('1 tab put to sleep.')).toBeVisible()
  expect(
    await popup.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((t) => t.url),
    ),
  ).toEqual(['https://unchanged.test/'])
  for (const id of [changed, fresh])
    expect(await popup.evaluate((id) => chrome.tabs.get(id), id)).toMatchObject({
      discarded: false,
    })
})

test('a same-address reload while manual sleep is queued invalidates the click', async ({
  extension: { popup, worker },
}) => {
  const target = await openTab(popup, 'https://same.test/draft')
  const other = await openTab(popup, 'https://other.test/', true)
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const get = session.get.bind(session)
    chrome.runtime.onMessage.addListener((message) => {
      if (message.action === 'sleep') void session.set({ clicked: true })
    })
    session.get = (async (key: string) => {
      if (key === 'repeatSleepTabs') {
        session.get = get
        await new Promise<void>((resolve) => {
          function resume(changes: Record<string, chrome.storage.StorageChange>) {
            if (changes.resume) {
              session.onChanged.removeListener(resume)
              resolve()
            }
          }
          session.onChanged.addListener(resume)
          void session.set({ waiting: true })
        })
      }
      return get(key)
    }) as unknown as typeof session.get
  })
  const seen = (key: string) =>
    popup.evaluate(async (key) => (await chrome.storage.session.get(key))[key], key)
  await popup.evaluate((id) => chrome.tabs.move(id, { index: 1 }), target)
  await expect.poll(() => seen('waiting')).toBe(true)
  await popup.evaluate((id) => chrome.tabs.reload(id), other)
  await popup.getByRole('button', { name: 'Sleep 1 tab' }).click()
  await expect.poll(() => seen('clicked')).toBe(true)
  await popup.evaluate(
    (id) =>
      new Promise<void>((resolve) => {
        function loaded(tabId: number, info: chrome.tabs.OnUpdatedInfo) {
          if (tabId === id && info.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(loaded)
            resolve()
          }
        }
        chrome.tabs.onUpdated.addListener(loaded)
        void chrome.tabs.reload(id)
      }),
    target,
  )
  await popup.evaluate(() => chrome.storage.session.set({ resume: true }))
  await expect(popup.getByText('No tabs ready for sleep.')).toBeVisible()
  expect(await popup.evaluate((id) => chrome.tabs.get(id), target)).toMatchObject({
    discarded: false,
  })
})
