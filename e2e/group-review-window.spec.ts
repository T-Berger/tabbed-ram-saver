import { expect } from '@playwright/test'
import { groupThenSleep, openTab, test } from './fixtures'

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
