import { expect } from '@playwright/test'
import { drainWorker, groupThenSleep, groupedTimers, openTab, test } from './fixtures'

test('review opens separately, keeps the active page safe and makes no changes on preview', async ({
  extension: { popup },
}) => {
  const pageA = await openTab(popup, 'https://pair.test/draft')
  const pageB = await openTab(popup, 'https://pair.test/article')
  await popup.evaluate(
    async ([a, b]) => {
      const groupId = await chrome.tabs.group({ tabIds: [a!, b!] })
      await chrome.tabGroups.update(groupId, { title: 'pair.test' })
      await chrome.tabs.update(a!, { active: true })
      await chrome.tabs.update(b!, { autoDiscardable: false })
    },
    [pageA, pageB],
  )
  await groupThenSleep(popup)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const opened = popup.context().waitForEvent('page')
  await popup.getByRole('button', { name: 'Review open groups across windows' }).click()
  const review = await opened
  await expect(review.getByRole('heading', { name: 'Review background tabs' })).toBeVisible()
  await expect(review.getByText('Tabs in this timer').locator('..').locator('dd')).toHaveText('1')
  await expect(
    review.getByText('Of these, auto-discard is off').locator('..').locator('dd'),
  ).toHaveText('1')
  await expect(review.getByRole('checkbox', { name: 'Include custom groups' })).not.toBeChecked()
  await expect(review.getByRole('button', { name: 'Start timer' })).toBeEnabled()
  expect(await review.evaluate(async () => (await chrome.windows.getCurrent()).type)).toBe('popup')
  expect(
    await review.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true)
  await review.close()
  expect(await popup.evaluate(async (id) => chrome.tabs.get(id), pageA)).toMatchObject({
    active: true,
    discarded: false,
  })
  expect(await popup.evaluate(async (id) => chrome.tabs.get(id), pageB)).toMatchObject({
    autoDiscardable: false,
    discarded: false,
  })
})

test('a broken pair cannot reuse its one-time deadline after a quick rejoin', async ({
  extension: { popup },
}) => {
  const first = await openTab(popup, 'https://rejoin.test/first')
  const second = await openTab(popup, 'https://rejoin.test/second')
  const groupId = await popup.evaluate(
    async ([one, two]) => {
      const id = await chrome.tabs.group({ tabIds: [one!, two!] })
      await chrome.tabGroups.update(id, { title: 'rejoin.test' })
      for (const tab of [one!, two!]) await chrome.tabs.update(tab, { autoDiscardable: false })
      return id
    },
    [first, second],
  )
  await groupThenSleep(popup)
  const review = await popup.context().newPage()
  await review.clock.install()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByRole('button', { name: 'Start timer' }).click()
  await review.clock.fastForward(55_000)
  await popup.evaluate(
    async ({ first, groupId }) => {
      await chrome.tabs.ungroup(first)
      await chrome.tabs.group({ groupId, tabIds: first })
    },
    { first, groupId },
  )
  await review.clock.fastForward(6_000)
  await expect(review.getByRole('heading', { name: 'Timer finished' })).toBeVisible()
  expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toHaveLength(0)
})

test('a regular timer stays separate without breaking the pair for its untimed sibling', async ({
  extension: { popup },
}) => {
  const timed = await openTab(popup, 'https://mixed.test/timed')
  const blocked = await openTab(popup, 'https://mixed.test/untimed')
  await popup.evaluate((id) => chrome.tabs.update(id, { autoDiscardable: false }), blocked)
  await groupThenSleep(popup)
  await expect.poll(() => groupedTimers(popup)).toEqual([timed])
  const timers = () => popup.evaluate(() => chrome.storage.session.get('idleSince'))
  const before = await timers()
  const review = await popup.context().newPage()
  await review.clock.install()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  const count = review.getByText('Tabs in this timer').locator('..').locator('dd')
  await expect(count).toHaveText('1')
  await expect(review.getByText(/1 tab already has a separate timer/)).toBeVisible()
  await review.getByRole('checkbox', { name: 'Include custom groups' }).check()
  await expect(count).toHaveText('1')
  await review.getByRole('button', { name: 'Start timer' }).click()
  await expect(review.getByText(/may sleep sooner/)).toBeVisible()
  await review.clock.fastForward(61_000)
  await expect(review.getByRole('heading', { name: 'Timer finished' })).toBeVisible()
  expect(await timers()).toEqual(before)
  expect(
    await popup.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((t) => t.url),
    ),
  ).toEqual(['https://mixed.test/untimed'])
})

for (const stage of ['preview', 'countdown'] as const) {
  test(
    'changing settings invalidates a one-time ' + stage + ' immediately',
    async ({ extension: { popup } }) => {
      const first = await openTab(popup, 'https://review.test/one')
      const second = await openTab(popup, 'https://review.test/two')
      await popup.evaluate(
        async (ids) => {
          for (const id of ids) await chrome.tabs.update(id, { autoDiscardable: false })
        },
        [first, second],
      )
      await groupThenSleep(popup)
      await drainWorker(popup)
      const review = await popup.context().newPage()
      await review.clock.install()
      await review.goto(new URL('existing-groups.html', popup.url()).href)
      const start = review.getByRole('button', { name: 'Start timer' })
      await expect(start).toBeEnabled()
      if (stage === 'countdown') {
        await start.click()
        await expect(review.getByRole('timer')).toBeVisible()
      }

      await popup.getByLabel('Then sleep grouped tabs').selectOption('0')
      await expect(review.getByText(/Tabbed settings changed/)).toBeVisible()
      await expect(start).toHaveCount(0)
      await expect(review.getByRole('timer')).toHaveCount(0)
      await review.clock.fastForward(61_000)
      expect(await popup.evaluate(() => chrome.tabs.query({ discarded: true }))).toHaveLength(0)
      await review.getByRole('button', { name: 'Refresh' }).click()
      await expect(review.getByText(/Turn on grouped sleep/)).toBeVisible()
    },
  )
}
