import { expect, type Page } from '@playwright/test'
import { test, openTab, groupThenSleep, drainWorker } from './fixtures'

async function oldPair(popup: Page, host: string, title = host) {
  const first = await openTab(popup, 'https://' + host + '/a')
  const second = await openTab(popup, 'https://' + host + '/b')
  const groupId = await popup.evaluate(
    async ({ first, second, title }) => {
      const groupId = await chrome.tabs.group({ tabIds: [first, second] })
      await chrome.tabGroups.update(groupId, { title })
      await chrome.tabs.update(first, { autoDiscardable: false })
      await chrome.tabs.update(second, { autoDiscardable: false })
      return groupId
    },
    { first, second, title },
  )
  return { first, second, groupId }
}

async function reviewGroups(popup: Page) {
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  await review.clock.install()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await expect(review.getByRole('checkbox', { name: 'Include custom groups' })).not.toBeChecked()
  return review
}

async function sleeping(page: Page) {
  return page.evaluate(async () =>
    (await chrome.tabs.query({ discarded: true })).map((t) => t.url).sort(),
  )
}

test('existing website groups sleep after a full minute while custom and ungrouped tabs stay awake', async ({
  extension: { popup },
}) => {
  await oldPair(popup, 'docs.test')
  await oldPair(popup, 'custom.test', 'Research')
  await openTab(popup, 'https://other.test/')
  const review = await reviewGroups(popup)
  await review.clock.fastForward(65_000)
  expect(await sleeping(popup)).toEqual([])
  await review.getByRole('button', { name: 'Start timer' }).click()
  await review.clock.fastForward(55_000)
  await expect(review.getByRole('timer')).toBeVisible()
  expect(await sleeping(popup)).toEqual([])
  await review.clock.fastForward(6_000)
  await expect(review.getByRole('heading', { name: 'Timer finished' })).toBeVisible()
  expect(await sleeping(popup)).toEqual(['https://docs.test/a', 'https://docs.test/b'])
})

test('custom groups require opt-in and edited groups and visited tabs are skipped', async ({
  extension: { popup },
}) => {
  const changed = await oldPair(popup, 'edit.test', 'Research')
  const visited = await oldPair(popup, 'old.test', 'Reading')
  const review = await reviewGroups(popup)
  const start = review.getByRole('button', { name: 'Start timer' })
  await expect(start).toBeDisabled()
  await review.getByRole('checkbox', { name: 'Include custom groups' }).check()
  await start.click()
  await popup.evaluate(
    async ({ group, tab }) => {
      await chrome.tabGroups.update(group, { title: 'Revised' })
      await chrome.tabGroups.update(group, { title: 'Research' })
      await chrome.tabs.update(tab, { active: true })
    },
    { group: changed.groupId, tab: visited.first },
  )
  await review.bringToFront()
  await review.clock.fastForward(61_000)
  await expect(review.getByRole('heading', { name: 'Timer finished' })).toBeVisible()
  expect(await sleeping(popup)).toEqual(['https://old.test/b'])
})

test('canceling an existing-group timer keeps the original tabs and auto-discard flags', async ({
  extension: { popup },
}) => {
  const pair = await oldPair(popup, 'cancel.test')
  const review = await reviewGroups(popup)
  await review.getByRole('button', { name: 'Start timer' }).click()
  await review.getByRole('button', { name: 'Cancel timer' }).click()
  await review.clock.fastForward(65_000)
  await expect(review.getByRole('heading', { name: 'Timer canceled' })).toBeVisible()
  expect(await sleeping(popup)).toEqual([])
  expect(
    await popup.evaluate(
      async (id) => (await chrome.tabs.query({ groupId: id })).map((t) => t.autoDiscardable),
      pair.groupId,
    ),
  ).toEqual([false, false])
})
