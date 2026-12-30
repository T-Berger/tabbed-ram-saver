import { expect } from '@playwright/test'
import {
  checkAt,
  drainWorker,
  groupedTimers,
  groupOf,
  groupThenSleep,
  loadTab,
  openTab,
  test,
} from './fixtures'

for (const change of ['close', 'ungroup', 'navigate'] as const) {
  test(
    'Auto-group releases the last matching tab after ' + change,
    async ({ extension: { popup, worker } }) => {
      const personal = await openTab(popup, 'https://personal.test/notes')
      const custom = await popup.evaluate(async (id) => {
        const group = await chrome.tabs.group({ tabIds: id })
        await chrome.tabGroups.update(group, { title: 'Reading list', color: 'pink' })
        return group
      }, personal)
      await groupThenSleep(popup)
      const first = await openTab(popup, 'https://pair.test/first')
      await drainWorker(popup)
      expect(await groupOf(popup, first)).toBe(-1)
      const second = await openTab(popup, 'https://pair.test/second')
      await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
      const original = await groupOf(popup, first)
      expect(original).toBeGreaterThanOrEqual(0)
      expect(await groupOf(popup, second)).toBe(original)

      if (change === 'close') await popup.evaluate((id) => chrome.tabs.remove(id), second)
      else if (change === 'ungroup') await popup.evaluate((id) => chrome.tabs.ungroup(id), second)
      else await loadTab(popup, second, 'https://unrelated.test/away')

      await expect.poll(() => groupOf(popup, first)).toBe(-1)
      if (change !== 'close') await expect.poll(() => groupOf(popup, second)).toBe(-1)
      await expect.poll(() => groupedTimers(popup)).toEqual([])
      await checkAt(popup, worker, Date.now() + 65_000)
      expect(await popup.evaluate((id) => chrome.tabs.get(id), first)).toMatchObject({
        groupId: -1,
        discarded: false,
        url: 'https://pair.test/first',
      })
      expect(await popup.evaluate(() => chrome.tabGroups.query({}))).toMatchObject([
        { id: custom, title: 'Reading list', color: 'pink' },
      ])

      // Keep exactly two matching pages when the next navigation triggers a scan.
      if (change === 'ungroup') await popup.evaluate((id) => chrome.tabs.remove(id), second)
      const fresh = await openTab(popup, 'https://pair.test/fresh')
      await expect.poll(() => groupedTimers(popup)).toEqual([first, fresh].sort((a, b) => a - b))
      const pair = await groupOf(popup, first)
      expect(pair).toBeGreaterThanOrEqual(0)
      expect(pair).not.toBe(custom)
      expect(await groupOf(popup, fresh)).toBe(pair)
      expect(await groupOf(popup, personal)).toBe(custom)
      expect(await popup.evaluate(() => chrome.tabGroups.query({}))).toHaveLength(2)
    },
  )
}

test('Auto-group also removes a singleton when sleep is off', async ({ extension: { popup } }) => {
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  await expect(popup.getByLabel('Then sleep grouped tabs')).toHaveValue('0')
  const first = await openTab(popup, 'https://pair.test/first')
  const second = await openTab(popup, 'https://pair.test/second')
  await expect.poll(() => groupOf(popup, first)).toBeGreaterThanOrEqual(0)
  await drainWorker(popup)
  expect(await groupOf(popup, second)).toBe(await groupOf(popup, first))
  await popup.evaluate((id) => chrome.tabs.remove(id), second)
  await expect.poll(() => groupOf(popup, first)).toBe(-1)
})

test('distinct exact URLs get unique titles, then switching to website mode merges only owned groups', async ({
  extension: { popup },
}) => {
  const personal = await openTab(popup, 'https://docs.test/private')
  const custom = await popup.evaluate(async (id) => {
    const group = await chrome.tabs.group({ tabIds: id })
    await chrome.tabGroups.update(group, { title: 'Docs', color: 'pink' })
    return group
  }, personal)
  const pages = []
  for (const id of ['one', 'one', 'two', 'two', 'three']) {
    pages.push(await openTab(popup, 'https://docs.test/view?p=' + id))
  }
  const mode = popup.getByLabel('Group tabs by')
  await mode.selectOption('page')
  await popup.getByRole('button', { name: 'Group by URL' }).click()
  await expect(popup.getByRole('status')).toHaveText('4 tabs grouped.')
  const names = () =>
    popup.evaluate(async () => (await chrome.tabGroups.query({})).map((g) => g.title).sort())
  expect(await names()).toEqual(['Docs', 'Docs 2', 'Docs 3'])
  expect(await groupOf(popup, pages[4]!)).toBe(-1)
  await mode.selectOption('site')
  await popup.getByRole('button', { name: 'Group by site' }).click()
  await expect.poll(names).toHaveLength(2)
  const destination = await groupOf(popup, pages[0]!)
  expect(destination).toBeGreaterThanOrEqual(0)
  expect(destination).not.toBe(custom)
  for (const id of pages) expect(await groupOf(popup, id)).toBe(destination)
  expect(await groupOf(popup, personal)).toBe(custom)
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), custom)).toMatchObject({
    title: 'Docs',
    color: 'pink',
  })
})

test('a third tab navigating away leaves a reusable pair and no competing site group', async ({
  extension: { popup },
}) => {
  const a = await openTab(popup, 'https://orchard.test/a')
  const b = await openTab(popup, 'https://orchard.test/b')
  const c = await openTab(popup, 'https://orchard.test/c')
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(3)
  const pair = await groupOf(popup, a)
  await loadTab(popup, c, 'https://away.test/')
  await expect.poll(() => groupOf(popup, c)).toBe(-1)
  expect(await groupOf(popup, a)).toBe(pair)
  expect(await groupOf(popup, b)).toBe(pair)
  const d = await openTab(popup, 'https://orchard.test/d')
  await expect.poll(() => groupOf(popup, d)).toBe(pair)
  expect(await popup.evaluate(() => chrome.tabGroups.query({}))).toHaveLength(1)
})

test('auto-group follows a fast navigation to an existing same-site tab', async ({
  extension: { popup },
}) => {
  const destination = await openTab(popup, 'https://other.test/one')
  const survivor = await openTab(popup, 'https://pair.test/a')
  const moving = await openTab(popup, 'https://pair.test/b')
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
  await loadTab(popup, moving, 'https://other.test/two')
  await expect.poll(() => groupOf(popup, survivor)).toBe(-1)
  await expect.poll(() => groupOf(popup, moving)).toBeGreaterThanOrEqual(0)
  expect(await groupOf(popup, moving)).toBe(await groupOf(popup, destination))
  await expect.poll(() => groupedTimers(popup)).toEqual([destination, moving].sort((a, b) => a - b))
})

test('a different website added by hand stays in the group as it navigates', async ({
  extension: { popup },
}) => {
  const a = await openTab(popup, 'https://pair.test/a')
  const b = await openTab(popup, 'https://pair.test/b')
  const extra = await openTab(popup, 'https://other.test/one')
  const control = await openTab(popup, 'https://control.test/a')
  const sibling = await openTab(popup, 'https://control.test/b')
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(4)
  const groupId = await groupOf(popup, a)
  await popup.evaluate(({ groupId, extra }) => chrome.tabs.group({ groupId, tabIds: extra }), {
    groupId,
    extra,
  })
  await loadTab(popup, extra, 'https://other.test/one#next')
  // The control group is released by the same delayed cleanup pass.
  await popup.evaluate((id) => chrome.tabs.remove(id), sibling)
  await expect.poll(() => groupOf(popup, control)).toBe(-1)
  await drainWorker(popup)
  for (const id of [a, b, extra]) expect(await groupOf(popup, id)).toBe(groupId)
  expect(await groupedTimers(popup)).toEqual([])
})

test('older website groups can be combined or released individually without claiming them', async ({
  extension: { popup },
}) => {
  const create = async (url: string, title: string) => {
    const id = await openTab(popup, url)
    const group = await popup.evaluate(
      async ({ id, title }) => {
        const group = await chrome.tabs.group({ tabIds: id })
        await chrome.tabGroups.update(group, { title })
        return group
      },
      { id, title },
    )
    return { id, group }
  }
  const one = await create('https://www.one.test/a', 'One')
  const two = await create('https://www.one.test/b', 'One')
  const solo = await create('https://solo.test/a', 'Solo')
  const personal = await create('https://www.one.test/c', 'Research')
  const review = await popup.context().newPage()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByText('Review group cleanup (2)').click()
  expect(await groupOf(popup, solo.id)).toBe(solo.group)
  expect(await groupOf(popup, one.id)).not.toBe(await groupOf(popup, two.id))
  await review.getByRole('button', { name: 'Merge 2 groups' }).click()
  await expect(review.getByText('Review group cleanup (1)')).toBeVisible()
  expect(await groupOf(popup, one.id)).toBeGreaterThanOrEqual(0)
  expect(await groupOf(popup, one.id)).toBe(await groupOf(popup, two.id))
  expect(await groupOf(popup, personal.id)).toBe(personal.group)
  await review.getByText('Review group cleanup (1)').click()
  await review.getByRole('button', { name: 'Ungroup 1 tab' }).click()
  await expect.poll(() => groupOf(popup, solo.id)).toBe(-1)
  expect(
    await popup.evaluate(async () =>
      (await chrome.storage.session.getKeys()).filter((k) =>
        k.startsWith('tabbed-ram-saver-group-'),
      ),
    ),
  ).toEqual([])
})

test('a change after preview cancels cleanup instead of removing the newly named group', async ({
  extension: { popup },
}) => {
  const id = await openTab(popup, 'https://solo.test/a')
  const group = await popup.evaluate(async (id) => {
    const group = await chrome.tabs.group({ tabIds: id })
    await chrome.tabGroups.update(group, { title: 'Solo' })
    return group
  }, id)
  const review = await popup.context().newPage()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByText('Review group cleanup (1)').click()
  await popup.evaluate(
    (group) => chrome.tabGroups.update(group, { title: 'Keep this group' }),
    group,
  )
  await review.getByRole('button', { name: 'Ungroup 1 tab' }).click()
  await expect(review.getByRole('alert')).toContainText('Could not update this group')
  expect(await groupOf(popup, id)).toBe(group)
})

test('closing a sibling while the survivor changes websites still releases the last tab', async ({
  extension: { popup },
}) => {
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  const a = await openTab(popup, 'https://pair.test/a')
  const b = await openTab(popup, 'https://pair.test/b')
  await expect.poll(() => groupOf(popup, a)).toBeGreaterThanOrEqual(0)
  await drainWorker(popup)
  await popup.evaluate(
    async ({ a, b }) => {
      await chrome.tabs.update(a, { url: 'https://away.test/a' })
      await chrome.tabs.remove(b)
    },
    { a, b },
  )
  await expect.poll(() => groupOf(popup, a)).toBe(-1)
})

test('a pair shrinking before Chrome returns the new group ID leaves no untitled group', async ({
  extension: { popup, worker },
}) => {
  const a = await openTab(popup, 'https://pair.test/a')
  const b = await openTab(popup, 'https://pair.test/b')
  await worker.evaluate((remove) => {
    const group = chrome.tabs.group.bind(chrome.tabs)
    chrome.tabs.group = (async (opts: chrome.tabs.GroupOptions) => {
      chrome.tabs.group = group
      const result = await group(opts)
      await chrome.tabs.remove(remove)
      return result
    }) as typeof chrome.tabs.group
  }, b)
  await popup.getByRole('button', { name: 'Group by site' }).click()
  await drainWorker(popup)
  await expect.poll(() => groupOf(popup, a)).toBe(-1)
  expect(await popup.evaluate(() => chrome.tabGroups.query({}))).toEqual([])
})

test('reviewing a numbered duplicate keeps the old destination independent of automatic sleep', async ({
  extension: { popup },
}) => {
  const personal = await openTab(popup, 'https://www.one.test/old')
  const older = await popup.evaluate(async (id) => {
    const group = await chrome.tabs.group({ tabIds: id })
    await chrome.tabGroups.update(group, { title: 'One', color: 'pink' })
    return group
  }, personal)
  const one = await openTab(popup, 'https://www.one.test/first')
  const two = await openTab(popup, 'https://www.one.test/second')
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toHaveLength(2)
  const managed = await groupOf(popup, one)
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), managed)).toMatchObject({
    title: 'One 2',
  })
  const review = await popup.context().newPage()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByText('Review group cleanup (1)').click()
  await review.getByRole('button', { name: 'Merge 2 groups' }).click()
  await expect.poll(() => groupOf(popup, one)).toBe(older)
  expect(await groupOf(popup, two)).toBe(older)
  await expect.poll(() => groupedTimers(popup)).toEqual([])
  expect(await popup.evaluate(() => chrome.tabGroups.query({}))).toMatchObject([
    { title: 'One', color: 'pink' },
  ])
})

test('automatic grouping combines exact URL groups once the user selects website matching', async ({
  extension: { popup },
}) => {
  const mode = popup.getByLabel('Group tabs by')
  await mode.selectOption('page')
  await popup.getByRole('switch', { name: 'Auto-group' }).click()
  const tabs = []
  for (const path of ['one', 'one', 'two', 'two'])
    tabs.push(await openTab(popup, 'https://pair.test/' + path))
  const names = () =>
    popup.evaluate(async () => (await chrome.tabGroups.query({})).map((g) => g.title).sort())
  await expect.poll(names).toEqual(['Pair', 'Pair 2'])
  await mode.selectOption('site')
  await expect.poll(names).toHaveLength(1)
  const group = await groupOf(popup, tabs[0]!)
  expect(group).toBeGreaterThanOrEqual(0)
  for (const id of tabs) expect(await groupOf(popup, id)).toBe(group)
})
