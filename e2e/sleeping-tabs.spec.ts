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
