import { expect } from '@playwright/test'
import { drainWorker, groupOf, groupedTimers, groupThenSleep, openTab, test } from './fixtures'

test('compact labels keep distinct website identities and never authorize a personal group', async ({
  extension: { popup },
}) => {
  const first = await openTab(popup, 'https://www.example.com/one')
  const second = await openTab(popup, 'https://www.example.com/two')
  const third = await openTab(popup, 'https://example.net/one')
  const fourth = await openTab(popup, 'https://example.net/two')
  const manual = await openTab(popup, 'https://www.example.com/personal')
  const manual2 = await openTab(popup, 'https://www.example.com/personal2')
  await popup.evaluate(
    async (ids) => {
      const g = await chrome.tabs.group({ tabIds: ids })
      await chrome.tabGroups.update(g, { title: 'Example' })
    },
    [manual, manual2] as [number, number],
  )
  await groupThenSleep(popup)
  await expect
    .poll(() => groupedTimers(popup))
    .toEqual([first, second, third, fourth].sort((a, b) => a - b))
  const group = await groupOf(popup, first)
  expect(await groupOf(popup, second)).toBe(group)
  expect(await groupOf(popup, third)).not.toBe(group)
  expect(await popup.evaluate(async (g) => (await chrome.tabGroups.get(g)).title, group)).toBe(
    'Example',
  )
  const sibling = await openTab(popup, 'https://www.example.com/three')
  await expect.poll(() => groupOf(popup, sibling)).toBe(group)
  await popup.evaluate(
    async (ids) => {
      for (const id of ids) await chrome.tabs.update(id, { url: 'https://example.net/changed' })
    },
    [first, second, sibling],
  )
  await drainWorker(popup)
  await expect.poll(() => groupedTimers(popup)).toEqual([third, fourth].sort((a, b) => a - b))
})

test('shortening only approved website titles preserves repeat sleep and custom names', async ({
  extension: { popup },
}) => {
  const original = await openTab(popup, 'https://www.youtube.com/a')
  const sibling = await openTab(popup, 'https://www.youtube.com/b')
  const custom = await openTab(popup, 'https://www.youtube.com/c')
  const { group, id, personal } = await popup.evaluate(
    async ({ original, sibling, custom }) => {
      const group = await chrome.tabs.group({ tabIds: [original, sibling] })
      await chrome.tabGroups.update(group, { title: 'www.youtube.com', color: 'pink' })
      const personal = await chrome.tabs.group({ tabIds: [custom] })
      await chrome.tabGroups.update(personal, { title: 'Watch later' })
      for (const id of [original, sibling]) await chrome.tabs.update(id, { autoDiscardable: false })
      const first = await chrome.tabs.discard(original)
      await chrome.tabs.discard(sibling)
      return { group, id: first!.id!, personal }
    },
    { original, sibling, custom },
  )
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  await review.goto(new URL('/existing-groups.html', popup.url()).href)
  await review.getByRole('button', { name: 'Enable repeat sleep' }).click()
  await review.getByRole('button', { name: 'Shorten 1 group name' }).click()
  await expect(review.getByRole('button', { name: /Shorten/ })).toHaveCount(0)
  await drainWorker(popup)
  await review.reload()
  await expect(review.getByText('Repeat sleep enabled for 2 tabs')).toBeVisible()
  await expect(review.getByText('Remembered for restarts')).toBeVisible()
  expect(await popup.evaluate((g) => chrome.tabGroups.get(g), group)).toMatchObject({
    title: '▶️ YouTube',
    color: 'pink',
  })
  expect(await popup.evaluate((g) => chrome.tabGroups.get(g), personal)).toMatchObject({
    title: 'Watch later',
  })
  await review.getByRole('button', { name: 'Stop repeat sleep' }).click()
  await expect(review.getByRole('button', { name: 'Enable repeat sleep' })).toBeEnabled()
  expect(await review.evaluate(() => chrome.storage.local.get('repeatRecovery'))).toEqual({})
  await review.getByRole('button', { name: 'Enable repeat sleep' }).click()
  await expect(review.getByText('Repeat sleep enabled for 2 tabs')).toBeVisible()
  await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), id)
  await expect
    .poll(() => popup.evaluate((id) => chrome.tabs.get(id), id))
    .toMatchObject({ active: true, status: 'complete' })
  await popup.bringToFront()
  await expect.poll(() => groupedTimers(popup)).toEqual([id])
})
