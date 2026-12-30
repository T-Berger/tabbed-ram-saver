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

test('repeat sleep reports only the approvals that can survive a browser restart', async ({
  extension: { popup },
}) => {
  await sleepingPair(popup, 'regular.test')
  const first = await openTab(popup, 'https://duplicate.test/same')
  const second = await openTab(popup, 'https://duplicate.test/same')
  await popup.evaluate(
    async ({ first, second }) => {
      const group = await chrome.tabs.group({ tabIds: [first, second] })
      await chrome.tabGroups.update(group, { title: 'duplicate.test' })
      // Only the first copy qualifies. After a restart the URLs cannot distinguish them.
      await chrome.tabs.update(first, { autoDiscardable: false })
      await chrome.tabs.discard(first)
    },
    { first, second },
  )

  const review = await enable(popup)
  await expect(review.getByText('Repeat sleep enabled for 3 tabs', { exact: true })).toBeVisible()
  await expect(
    review.getByText('2 of 3 tabs remembered for restarts', { exact: true }),
  ).toBeVisible()
  await expect(
    review.getByText(
      'Chrome may not restore the other approvals if a group changed or has identical pages.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(review.getByText('Remembered for restarts', { exact: true })).toHaveCount(0)
})

test('closing the last matching sibling pauses repeat sleep until another joins', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://pair.test/first')
  const other = await openTab(popup, 'https://pair.test/other')
  const { groupId, approved } = await popup.evaluate(
    async ({ first, other }) => {
      const groupId = await chrome.tabs.group({ tabIds: [first, other] })
      await chrome.tabGroups.update(groupId, { title: 'pair.test' })
      await chrome.tabs.update(first, { autoDiscardable: false })
      const approved = (await chrome.tabs.discard(first))!.id!
      return { groupId, approved }
    },
    { first, other },
  )
  const review = await enable(popup)
  const url = review.url()
  await expect(review.getByText('Remembered for restarts', { exact: true })).toBeVisible()

  await popup.evaluate((id) => chrome.tabs.remove(id), other)
  await drainWorker(popup)
  await expect(review.getByText('Repeat sleep paused for 1 tab', { exact: true })).toBeVisible()
  await review.close()
  const paused = await popup.context().newPage()
  await paused.goto(url)
  const region = paused.getByRole('region', { name: 'Repeat sleep' })
  await expect(region.getByText('Repeat sleep paused for 1 tab', { exact: true })).toBeVisible()
  await expect(
    region.getByText(
      'Add a second tab from the same website to this group to resume repeat sleep. Until then, the approval won’t survive a restart.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(region.getByRole('button', { name: 'Remember after restart' })).toHaveCount(0)
  await expect(region.getByText('Remembered for restarts', { exact: true })).toHaveCount(0)
  await expect(region.getByRole('button', { name: 'Stop repeat sleep' })).toBeVisible()

  await wakeAndLeave(popup, approved)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const details = popup.getByRole('dialog')
  await expect(details.getByText('Repeat sleep paused for 1 tab')).toBeVisible()
  await expect(details).toContainText('Add a second tab from the same website to this group')
  await expect(details).not.toContainText(/auto-discard|allow once|one-time sleep/i)
  await expect(popup.locator('footer')).toHaveText(/^Repeat sleep paused/)
  expect(await groupedTimers(popup)).toEqual([])
  const rejoin = Date.now() + 65_000
  await checkAt(popup, worker, rejoin)
  expect(await popup.evaluate((id) => chrome.tabs.get(id), approved)).toMatchObject({
    discarded: false,
    groupId,
  })

  const fresh = await openTab(popup, 'https://pair.test/fresh')
  await popup.evaluate(({ groupId, fresh }) => chrome.tabs.group({ groupId, tabIds: fresh }), {
    groupId,
    fresh,
  })
  await drainWorker(popup)
  await expect(region.getByText('Repeat sleep enabled for 1 tab', { exact: true })).toBeVisible()
  await expect(region.getByText('Remembered for restarts', { exact: true })).toBeVisible()
  await expect(details).toContainText('Repeat sleep is on for 1 tab in this window.')
  await expect(details).toContainText('Grouped timer running')
  await expect(details).not.toContainText(/repeat sleep paused|add a second tab/i)
  await expect(popup.locator('footer')).toHaveText(/^1 grouped timer running/)
  const approvals = () =>
    popup.evaluate(async () =>
      Object.keys((await chrome.storage.session.get('repeatSleepTabs')).repeatSleepTabs ?? {}),
    )
  expect(await approvals()).toEqual([String(approved)])
  expect(await groupedTimers(popup)).toEqual([approved])
  await checkAt(popup, worker, rejoin + 59_999)
  expect(await popup.evaluate((id) => chrome.tabs.get(id), approved)).toMatchObject({
    discarded: false,
  })
  await checkAt(popup, worker, rejoin + 60_000)
  // Chrome can replace the approved tab's ID when discarding it.
  const members = await popup.evaluate((groupId) => chrome.tabs.query({ groupId }), groupId)
  const original = members.find((tab) => tab.url === 'https://pair.test/first')
  expect(original).toMatchObject({ discarded: true, autoDiscardable: false })
  expect(members.find((tab) => tab.id === fresh)).toMatchObject({ discarded: false })
  expect(await approvals()).toEqual([String(original!.id)])
})

test('a mixed group shows paused approvals separately from a running timer', async ({
  extension: { popup },
}) => {
  const mixed = await sleepingPair(popup, 'mixed.test')
  const regular = await sleepingPair(popup, 'regular.test')
  const review = await enable(popup)
  await wakeAndLeave(popup, regular.id)
  const extra = await openTab(popup, 'https://different.test/')
  await popup.evaluate(({ groupId, extra }) => chrome.tabs.group({ groupId, tabIds: extra }), {
    groupId: mixed.groupId,
    extra,
  })
  await expect(review.getByText('Repeat sleep paused for 2 tabs')).toBeVisible()
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const details = popup.getByRole('dialog')
  await expect(details).toContainText('Repeat sleep paused for 2 tabs')
  await expect(details).toContainText('all from the same website')
  await expect(details).not.toContainText('Add a second tab')
  await expect(details).toContainText('Repeat sleep is on for 2 tabs in this window.')
  await expect(details).toContainText('Already asleep')
  expect(await groupedTimers(popup)).toEqual([regular.id])
})

test('a session-only approval can still be saved while a different group is paused', async ({
  extension: { popup },
}) => {
  const pair = await sleepingPair(popup, 'regular.test')
  const split = await sleepingPair(popup, 'split.test')
  await groupThenSleep(popup)
  await drainWorker(popup)
  const url = new URL('existing-groups.html', popup.url()).href
  const review = await popup.context().newPage()
  await review.goto(url)
  const region = review.getByRole('region', { name: 'Repeat sleep' })
  await expect(region.getByRole('button', { name: 'Enable repeat sleep' })).toBeVisible()
  const other = await popup.context().newPage()
  await other.goto(url)
  await other.getByRole('button', { name: 'Enable repeat sleep' }).click()
  await expect(region.getByText('Repeat sleep enabled for 4 tabs')).toBeVisible()
  await other.close()
  await popup.evaluate((id) => chrome.tabs.remove(id), split.id)
  await drainWorker(popup)
  await expect(region.getByText('Repeat sleep enabled for 2 tabs')).toBeVisible()
  await expect(region.getByText('Repeat sleep paused for 1 tab')).toBeVisible()
  await expect(region.getByText('2 of 3 tabs remembered for restarts')).toBeVisible()

  await expect(region).toContainText('Add a second tab')
  const extra = await openTab(popup, 'https://another.test/')
  await popup.evaluate(({ groupId, extra }) => chrome.tabs.group({ groupId, tabIds: extra }), {
    groupId: split.groupId,
    extra,
  })
  await drainWorker(popup)
  await expect(region).toContainText('all from the same website')
  await popup.evaluate((extra) => chrome.tabs.remove(extra), extra)
  await expect(region).toContainText('Add a second tab')

  // Upgrades from session-only approvals have no local recovery record.
  await popup.evaluate(() => chrome.storage.local.remove('repeatRecovery'))
  await region.getByRole('button', { name: 'Remember after restart' }).click()
  await expect(region.getByText('2 of 3 tabs remembered for restarts')).toBeVisible()
  await expect(region.getByRole('alert')).toHaveCount(0)
  const saved = await popup.evaluate(async () => {
    const { repeatRecovery } = await chrome.storage.local.get<{
      repeatRecovery: { groups: { group: number }[] }
    }>('repeatRecovery')
    return repeatRecovery.groups.map((g) => g.group)
  })
  expect(saved).toEqual([pair.groupId])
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

test('a queued alarm cannot beat an edit and immediate restoration of a repeat group', async ({
  extension: { popup, worker },
}) => {
  const pair = await sleepingPair(popup, 'race.test')
  const other = await openTab(popup, 'https://other.test/')
  const review = await enable(popup)
  await review.close()
  await wakeAndLeave(popup, pair.id)
  await expect.poll(() => groupedTimers(popup)).toEqual([pair.id])
  await drainWorker(popup)
  // Hold a move in the worker queue so a refresh, alarm and both edits
  // arrive before the first queued refresh can consume the change markers.
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const get = session.get.bind(session)
    const now = Date.now()
    Date.now = () => now + 65_000
    chrome.alarms.onAlarm.addListener(() => void session.set({ alarmSeen: true }))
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
  await popup.evaluate((id) => chrome.tabs.move(id, { index: 0 }), other)
  await expect.poll(() => seen('waiting')).toBe(true)
  await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), other)
  await popup.evaluate(() => chrome.alarms.create('check-idle-tabs', { when: Date.now() + 100 }))
  await expect.poll(() => seen('alarmSeen')).toBe(true)
  await popup.evaluate(async (group) => {
    await chrome.tabGroups.update(group, { title: 'Edited' })
    await chrome.tabGroups.update(group, { title: 'race.test' })
    await chrome.storage.session.set({ resume: true })
  }, pair.groupId)
  await drainWorker(popup)
  expect(await seen('repeatSleepTabs')).toEqual({})
  expect(await popup.evaluate((id) => chrome.tabs.get(id), pair.id)).toMatchObject({
    discarded: false,
  })
})
