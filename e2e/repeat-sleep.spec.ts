import { expect, type Page } from '@playwright/test'
import { checkAt, drainWorker, groupedTimers, groupThenSleep, openTab, test } from './fixtures'

async function sleepingPair(popup: Page, host: string, title = host) {
  const first = await openTab(popup, 'https://' + host + '/first')
  const second = await openTab(popup, 'https://' + host + '/second')
  return popup.evaluate(
    async ({ first, second, title }) => {
      const groupId = await chrome.tabs.group({ tabIds: [first, second] })
      await chrome.tabGroups.update(groupId, { title })
      for (const id of [first, second]) await chrome.tabs.update(id, { autoDiscardable: false })
      const discarded = await chrome.tabs.discard(first)
      const sibling = await chrome.tabs.discard(second)
      if (!discarded?.discarded || !sibling?.discarded) throw new Error('Test tabs did not sleep')
      return { id: discarded.id!, groupId }
    },
    { first, second, title },
  )
}

async function enable(popup: Page) {
  await groupThenSleep(popup)
  await drainWorker(popup)
  const review = await popup.context().newPage()
  await review.goto(new URL('existing-groups.html', popup.url()).href)
  await review.getByRole('button', { name: 'Enable repeat sleep', exact: true }).click()
  await expect(review.getByRole('button', { name: 'Stop repeat sleep', exact: true })).toBeVisible()
  return review
}

async function wakeAndLeave(popup: Page, id: number) {
  await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), id)
  await expect
    .poll(() => popup.evaluate((id) => chrome.tabs.get(id), id))
    .toMatchObject({ active: true, status: 'complete', discarded: false, autoDiscardable: false })
  await popup.bringToFront()
  await expect
    .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).active, id))
    .toBe(false)
  await drainWorker(popup)
}

test('repeat sleep gives only enrolled tabs a full minute after each wake and follows replacement IDs', async ({
  extension: { popup, worker },
}) => {
  const pair = await sleepingPair(popup, 'repeat.test')
  const custom = await sleepingPair(popup, 'custom.test', 'Research')
  const review = await enable(popup)
  await review.close()
  await wakeAndLeave(popup, custom.id)
  const fresh = await openTab(popup, 'https://repeat.test/new')
  await popup.evaluate(({ groupId, fresh }) => chrome.tabs.group({ groupId, tabIds: fresh }), {
    groupId: pair.groupId,
    fresh,
  })
  let id = pair.id
  for (let cycle = 0; cycle < 2; cycle++) {
    await wakeAndLeave(popup, id)
    await expect.poll(() => groupedTimers(popup)).toEqual([id])
    const since = await popup.evaluate(
      async (id) =>
        (await chrome.storage.session.get<{ idleSince: Record<number, number> }>('idleSince'))
          .idleSince[id]!,
      id,
    )
    await checkAt(popup, worker, since + 59_999)
    expect(await popup.evaluate((id) => chrome.tabs.get(id), id)).toMatchObject({
      discarded: false,
    })
    await checkAt(popup, worker, since + 60_000)
    const replacement = await popup.evaluate(
      async (groupId) =>
        (await chrome.tabs.query({ groupId })).find((t) => t.url === 'https://repeat.test/first'),
      pair.groupId,
    )
    expect(replacement).toMatchObject({ discarded: true, autoDiscardable: false })
    expect(replacement!.id).not.toBe(id)
    id = replacement!.id!
    await expect.poll(() => groupedTimers(popup)).toEqual([])
  }
  for (const other of [custom.id, fresh]) {
    expect(await popup.evaluate((id) => chrome.tabs.get(id), other)).toMatchObject({
      discarded: false,
    })
  }
})

test('stopping repeat sleep cancels a running timer for an earlier group', async ({
  extension: { popup, worker },
}) => {
  const pair = await sleepingPair(popup, 'stop.test')
  const review = await enable(popup)
  await wakeAndLeave(popup, pair.id)
  await expect.poll(() => groupedTimers(popup)).toEqual([pair.id])
  await review.bringToFront()
  await review.getByRole('button', { name: 'Stop repeat sleep', exact: true }).click()
  await expect.poll(() => groupedTimers(popup)).toEqual([])
  await checkAt(popup, worker, Date.now() + 120_000)
  expect(await popup.evaluate((id) => chrome.tabs.get(id), pair.id)).toMatchObject({
    discarded: false,
    autoDiscardable: false,
  })
})

test('the real grouped alarm puts a previously blocked tab back to sleep after it leaves the foreground', async ({
  extension: { popup },
}) => {
  test.setTimeout(115_000)
  const pair = await sleepingPair(popup, 'resleep.test')
  const review = await enable(popup)
  await review.close()
  await wakeAndLeave(popup, pair.id)
  await expect.poll(() => groupedTimers(popup)).toEqual([pair.id])
  const since = await popup.evaluate(
    async (id) =>
      (await chrome.storage.session.get<{ idleSince: Record<number, number> }>('idleSince'))
        .idleSince[id]!,
    pair.id,
  )
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  await expect(popup.getByText('Grouped timer running')).toBeVisible()
  await expect(popup.getByText('Repeat sleep is on for 2 tabs in this window.')).toBeVisible()
  await expect
    .poll(
      async () =>
        popup.evaluate(
          async (groupId) => (await chrome.tabs.query({ groupId, discarded: true })).length,
          pair.groupId,
        ),
      { timeout: 98_000, intervals: [1000] },
    )
    .toBe(2)
  expect(Date.now() - since).toBeGreaterThanOrEqual(60_000)
  expect(
    await popup.evaluate(
      async () =>
        Object.keys(
          (
            await chrome.storage.session.get<{ repeatSleepTabs: Record<string, unknown> }>(
              'repeatSleepTabs',
            )
          ).repeatSleepTabs,
        ).length,
    ),
  ).toBe(2)
})

for (const action of ['rename', 'leave', 'site', 'timer'] as const) {
  test(
    'repeat sleep loses approval after a temporary change to ' + action,
    async ({ extension: { popup, worker } }) => {
      const pair = await sleepingPair(popup, 'guard.test')
      const review = await enable(popup)
      await review.close()
      await wakeAndLeave(popup, pair.id)
      await expect.poll(() => groupedTimers(popup)).toEqual([pair.id])
      if (action === 'timer') {
        await popup.getByLabel('Then sleep grouped tabs').selectOption('0')
        await groupThenSleep(popup)
      } else {
        await popup.evaluate(
          async ({ id, groupId, action }) => {
            if (action === 'rename') {
              await chrome.tabGroups.update(groupId, { title: 'Edited' })
              await chrome.tabGroups.update(groupId, { title: 'guard.test' })
            } else if (action === 'leave') {
              await chrome.tabs.ungroup(id)
              await chrome.tabs.group({ groupId, tabIds: id })
            } else {
              await chrome.tabs.update(id, { url: 'https://other.test/' })
            }
          },
          { ...pair, action },
        )
      }
      if (action === 'site') {
        await expect
          .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).url, pair.id))
          .toBe('https://other.test/')
        await popup.evaluate(
          (id) => chrome.tabs.update(id, { url: 'https://guard.test/first' }),
          pair.id,
        )
        await expect
          .poll(() => popup.evaluate(async (id) => (await chrome.tabs.get(id)).url, pair.id))
          .toBe('https://guard.test/first')
      }
      await drainWorker(popup)
      await expect.poll(() => groupedTimers(popup)).toEqual([])
      await checkAt(popup, worker, Date.now() + 120_000)
      expect(await popup.evaluate((id) => chrome.tabs.get(id), pair.id)).toMatchObject({
        discarded: false,
      })
    },
  )
}

test('a failed ownership lookup during a quick rename cannot leave repeat permission behind', async ({
  extension: { popup, worker },
}) => {
  const pair = await sleepingPair(popup, 'rename.test')
  const review = await enable(popup)
  await review.close()
  await wakeAndLeave(popup, pair.id)
  await expect.poll(() => groupedTimers(popup)).toEqual([pair.id])
  await worker.evaluate((id) => {
    const session = chrome.storage.session
    const get = session.get.bind(session)
    session.get = (async (key: string) => {
      if (key === 'tabbed-ram-saver-group-' + id) {
        session.get = get
        await session.set({ simulatedOwnershipFailure: true })
        throw new Error('test session read failure')
      }
      return get(key)
    }) as unknown as typeof session.get
  }, pair.groupId)
  await popup.evaluate(async (id) => {
    await chrome.tabGroups.update(id, { title: 'Edited' })
    await chrome.tabGroups.update(id, { title: 'rename.test' })
  }, pair.groupId)
  await drainWorker(popup)
  expect(
    await popup.evaluate(() => chrome.storage.session.get('simulatedOwnershipFailure')),
  ).toEqual({ simulatedOwnershipFailure: true })
  await checkAt(popup, worker, Date.now() + 120_000)
  expect(await popup.evaluate(() => chrome.storage.session.get('repeatSleepTabs'))).toEqual({})
  expect(await popup.evaluate((id) => chrome.tabs.get(id), pair.id)).toMatchObject({
    discarded: false,
  })
})
