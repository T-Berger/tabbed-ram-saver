import { expect, type Page } from '@playwright/test'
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
  const other = await groupOf(popup, third)
  expect(other).not.toBe(group)
  const personal = await groupOf(popup, manual)
  const title = (id: number) =>
    popup.evaluate(async (g) => (await chrome.tabGroups.get(g)).title, id)
  expect(await title(personal)).toBe('Example')
  expect([await title(group), await title(other)].sort()).toEqual(['Example 2', 'Example 3'])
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

test('Auto-group uses plain names for websites and keeps meaningful subdomains', async ({
  extension: { popup },
}) => {
  const toggle = popup.getByRole('switch', { name: 'Auto-group' })
  await toggle.click()
  await expect(toggle).toBeChecked()
  for (const [site, title] of [
    ['www.orchard.de', 'Orchard'],
    ['www.youtube.com', 'YouTube'],
    ['shop.example.de', 'Shop.example'],
  ] as const) {
    const first = await openTab(popup, 'https://' + site + '/one')
    const second = await openTab(popup, 'https://' + site + '/two')
    await expect
      .poll(async () => {
        const group = await groupOf(popup, first)
        if (group < 0 || (await groupOf(popup, second)) !== group) return undefined
        return popup.evaluate(async (id) => (await chrome.tabGroups.get(id)).title, group)
      })
      .toBe(title)
  }
})

test('removing a legacy group icon preserves repeat sleep and custom names', async ({
  extension: { popup },
}) => {
  const original = await openTab(popup, 'https://www.youtube.com/a')
  const sibling = await openTab(popup, 'https://www.youtube.com/b')
  const custom = await openTab(popup, 'https://www.youtube.com/c')
  const { group, id, personal } = await popup.evaluate(
    async ({ original, sibling, custom }) => {
      const group = await chrome.tabs.group({ tabIds: [original, sibling] })
      await chrome.tabGroups.update(group, { title: '▶️ YouTube', color: 'pink' })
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
  // Simulate the label record written by the previous version. The user
  // still explicitly grants repeat sleep through the review page below.
  await popup.evaluate(
    (group) =>
      chrome.storage.session.set({
        ['review-label-' + group]: { title: '▶️ YouTube', host: 'www.youtube.com', color: 'pink' },
      }),
    group,
  )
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
    title: 'YouTube',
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

async function makeGroup(
  popup: Page,
  title: string,
  color: chrome.tabGroups.TabGroup['color'],
  first: string,
  second?: string,
) {
  const tabIds: [number, ...number[]] = [await openTab(popup, first)]
  if (second) tabIds.push(await openTab(popup, second))
  return popup.evaluate(
    async ({ title, color, tabIds }) => {
      const id = await chrome.tabs.group({ tabIds })
      await chrome.tabGroups.update(id, { title, color })
      return id
    },
    { title, color, tabIds },
  )
}

test('shortening only the reviewed website groups does not enable sleep or claim ownership', async ({
  extension: { popup },
}) => {
  const videos = await makeGroup(
    popup,
    'www.youtube.com',
    'blue',
    'https://www.youtube.com/a',
    'https://www.youtube.com/b',
  )
  const code = await makeGroup(popup, 'github.com', 'green', 'https://github.com/project')
  const mixed = await makeGroup(
    popup,
    'www.youtube.com',
    'purple',
    'https://www.youtube.com/c',
    'https://github.com/other',
  )
  const custom = await makeGroup(popup, 'Watch later', 'pink', 'https://www.youtube.com/d')
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  await review.goto(new URL('/existing-groups.html', popup.url()).href)
  const shorten = review.getByRole('button', { name: 'Shorten 2 group names', exact: true })
  await expect(shorten).toBeEnabled()

  // This group would qualify, but it was absent from the preview.
  const late = await makeGroup(popup, 'www.reddit.com', 'orange', 'https://www.reddit.com/news')
  await shorten.click()
  await expect
    .poll(() =>
      popup.evaluate(
        async (ids) =>
          Promise.all(
            ids.map(async (id) => {
              const { title, color } = await chrome.tabGroups.get(id)
              return [title, color]
            }),
          ),
        [videos, code, mixed, custom, late],
      ),
    )
    .toEqual([
      ['YouTube', 'blue'],
      ['GitHub', 'green'],
      ['www.youtube.com', 'purple'],
      ['Watch later', 'pink'],
      ['www.reddit.com', 'orange'],
    ])
  await drainWorker(popup)
  expect(await groupedTimers(popup)).toEqual([])
  expect(
    await popup.evaluate(async () => {
      const keys = await chrome.storage.session.getKeys()
      return keys.filter((key) => key.startsWith('tabbed-ram-saver-group-'))
    }),
  ).toEqual([])
  expect(await popup.evaluate(() => chrome.storage.local.get('repeatRecovery'))).toEqual({})
})

test('Shorten removes only matching legacy icons and leaves sleep permissions alone', async ({
  extension: { popup },
}) => {
  const videos = await makeGroup(popup, '▶️ YouTube', 'pink', 'https://www.youtube.com/a')
  const trees = await makeGroup(popup, '🌐 Orchard', 'green', 'https://www.orchard.de/fruit')
  const custom = await makeGroup(popup, '⭐ YouTube', 'blue', 'https://www.youtube.com/list')
  const mismatch = await makeGroup(popup, '▶️ YouTube', 'red', 'https://www.orchard.de/watch')
  await drainWorker(popup)
  const permissions = () =>
    popup.evaluate(async () => ({
      saved: await chrome.storage.local.get(['preferences', 'repeatRecovery']),
      session: await chrome.storage.session.get({ repeatSleepTabs: {}, idleSince: {} }),
    }))
  const before = await permissions()
  const review = await popup.context().newPage()
  await review.goto(new URL('/existing-groups.html', popup.url()).href)
  await review.getByRole('button', { name: 'Shorten 2 group names', exact: true }).click()
  await expect(review.getByRole('button', { name: /Shorten/ })).toHaveCount(0)
  await drainWorker(popup)
  for (const [id, title, color] of [
    [videos, 'YouTube', 'pink'],
    [trees, 'Orchard', 'green'],
    [custom, '⭐ YouTube', 'blue'],
    [mismatch, '▶️ YouTube', 'red'],
  ] as const) {
    expect(await popup.evaluate((id) => chrome.tabGroups.get(id), id)).toMatchObject({
      title,
      color,
    })
  }
  expect(await permissions()).toEqual(before)
})

test('group names can be previewed with sleep off and a later hand edit wins', async ({
  extension: { popup },
}) => {
  const tab = await openTab(popup, 'https://www.bahn.de/train')
  const id = await popup.evaluate(async (tab) => {
    const id = await chrome.tabs.group({ tabIds: [tab] })
    await chrome.tabGroups.update(id, { title: 'www.bahn.de' })
    return id
  }, tab)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const opened = popup.context().waitForEvent('page')
  await popup.getByRole('button', { name: 'Review open groups across windows' }).click()
  const review = await opened
  await expect(review.getByText(/Turn on grouped sleep/)).toBeVisible()
  await review.getByText('Preview names').click()
  await expect(review.getByText('Bahn', { exact: true })).toBeVisible()
  await popup.evaluate((id) => chrome.tabGroups.update(id, { title: 'My trip' }), id)
  await review.getByRole('button', { name: 'Shorten 1 group name' }).click()
  await expect(review.getByRole('alert')).toContainText('Some names could not be updated')
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), id)).toMatchObject({
    title: 'My trip',
  })
  await review.getByRole('button', { name: 'Refresh' }).click()
  await expect(review.getByText(/Turn on grouped sleep/)).toBeVisible()
  await expect(review.getByRole('button', { name: /Shorten/ })).toHaveCount(0)
  expect(await groupedTimers(popup)).toEqual([])
})

test('a manual edit during the last group lookup wins over shortening', async ({
  extension: { popup, worker },
}) => {
  const tab = await openTab(popup, 'https://www.example.org/page')
  const id = await popup.evaluate(async (tab) => {
    const id = await chrome.tabs.group({ tabIds: [tab] })
    await chrome.tabGroups.update(id, { title: 'www.example.org' })
    return id
  }, tab)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  await review.goto(new URL('/existing-groups.html', popup.url()).href)
  const change = review.getByRole('button', { name: 'Shorten 1 group name' })
  await expect(change).toBeEnabled()
  await worker.evaluate((target) => {
    const get = chrome.tabGroups.get.bind(chrome.tabGroups)
    chrome.tabGroups.get = (async (id: number) => {
      const previous = await get(id)
      if (id === target) {
        chrome.tabGroups.get = get
        await new Promise<void>((resolve, reject) => {
          function changed(group: chrome.tabGroups.TabGroup) {
            if (group.id !== id || group.title !== 'My reading list') return
            chrome.tabGroups.onUpdated.removeListener(changed)
            resolve()
          }
          chrome.tabGroups.onUpdated.addListener(changed)
          void chrome.tabGroups.update(id, { title: 'My reading list' }).catch(reject)
        })
      }
      return previous
    }) as typeof chrome.tabGroups.get
  }, id)
  await change.click()
  await expect(review.getByRole('alert')).toContainText('Some names could not be updated')
  expect(await popup.evaluate((id) => chrome.tabGroups.get(id), id)).toMatchObject({
    title: 'My reading list',
  })
})
