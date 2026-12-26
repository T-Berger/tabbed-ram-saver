import { expect, type Page, type Worker } from '@playwright/test'
import { test, openTab, groupThenSleep, groupedTimers, checkAt, drainWorker } from './fixtures'

function discarded(popup: Page) {
  return popup.evaluate(async () =>
    (await chrome.tabs.query({ discarded: true })).map((t) => t.url).sort(),
  )
}

async function grantOnce(popup: Page) {
  const active = await openTab(popup, 'https://revoke.test/current')
  const target = await openTab(popup, 'https://revoke.test/first')
  await popup.evaluate(
    async ({ active, target }) => {
      await chrome.tabs.update(target, { autoDiscardable: false })
      await chrome.tabs.update(active, { active: true })
    },
    { active, target },
  )
  await groupThenSleep(popup)
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  await popup.getByRole('button', { name: 'Allow once' }).click()
  await expect.poll(() => groupedTimers(popup)).toEqual([target])
  return { active, target }
}

async function rejectRemoval(worker: Worker, target: number, persistent = false) {
  await worker.evaluate(
    ({ target, persistent }) => {
      const session = chrome.storage.session
      const remove = session.remove.bind(session)
      session.remove = (async (key: string | string[]) => {
        if ([key].flat().includes('sleep-once-' + target)) {
          if (!persistent) session.remove = remove
          await session.set({ rejectedRemoval: true })
          throw Error('Simulate failed exception cleanup')
        }
        return remove(key)
      }) as typeof session.remove
    },
    { target, persistent },
  )
}

async function activateAndReturn(popup: Page, active: number, target: number) {
  await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), target)
  await drainWorker(popup)
  await popup.evaluate((id) => chrome.tabs.update(id, { active: true }), active)
}

for (const scenario of [
  'activation',
  'activation during storage failure',
  'navigation during storage failure',
] as const) {
  test('Allow once expires on ' + scenario, async ({ extension: { popup, worker } }) => {
    const { active, target } = await grantOnce(popup)
    if (scenario !== 'activation') await rejectRemoval(worker, target)
    if (scenario.startsWith('activation')) await activateAndReturn(popup, active, target)
    else {
      await popup.evaluate(
        (id) => chrome.tabs.update(id, { url: 'https://revoke.test/other' }),
        target,
      )
      await expect
        .poll(() => popup.evaluate((id) => chrome.tabs.get(id), target))
        .toMatchObject({
          status: 'complete',
          url: 'https://revoke.test/other',
          autoDiscardable: false,
        })
    }
    await drainWorker(popup)
    if (scenario !== 'activation')
      expect(await popup.evaluate(() => chrome.storage.session.get('rejectedRemoval'))).toEqual({
        rejectedRemoval: true,
      })
    await checkAt(popup, worker, Date.now() + 65000)
    expect(await discarded(popup)).toEqual([])
    expect(await groupedTimers(popup)).toEqual([])
    expect(
      await popup.evaluate((id) => chrome.storage.session.get('sleep-once-' + id), target),
    ).toEqual({})
  })
}

async function enableAllSites(popup: Page) {
  await popup.getByLabel('Idle time').selectOption('5')
  await popup.getByRole('switch', { name: 'Auto-sleep' }).click()
  await popup.getByRole('button', { name: 'Turn on Auto-sleep', exact: true }).click()
  await expect
    .poll(() => popup.evaluate(() => chrome.alarms.get('check-idle-tabs')))
    .toMatchObject({ periodInMinutes: 1 })
}

for (const action of ['navigate', 'reload'] as const) {
  test(
    'all-sites sleep restarts only the changed page timer — ' + action,
    async ({ extension: { popup, worker } }) => {
      const target = await openTab(popup, 'https://before.test/old')
      await openTab(popup, 'https://unrelated.test/same')
      await enableAllSites(popup)
      const start = Date.now() + 1000
      await checkAt(popup, worker, start)
      expect(await groupedTimers(popup)).toHaveLength(2)
      await worker.evaluate((time) => {
        Date.now = () => time
      }, start + 299000)
      const next = action === 'navigate' ? 'https://after.test/new' : 'https://before.test/old'
      await popup.evaluate(
        async ({ target, action, next }) => {
          const loaded = new Promise<void>((resolve) => {
            function completed(id: number, info: chrome.tabs.OnUpdatedInfo) {
              if (id !== target || info.status !== 'complete') return
              chrome.tabs.onUpdated.removeListener(completed)
              resolve()
            }
            chrome.tabs.onUpdated.addListener(completed)
          })
          if (action === 'navigate') await chrome.tabs.update(target, { url: next })
          else await chrome.tabs.reload(target)
          await loaded
        },
        { target, action, next },
      )
      await drainWorker(popup)
      await checkAt(popup, worker, start + 300000)
      expect(await discarded(popup)).toEqual(['https://unrelated.test/same'])
      await checkAt(popup, worker, start + 598999)
      expect(await discarded(popup)).toEqual(['https://unrelated.test/same'])
      await checkAt(popup, worker, start + 600000)
      expect(await discarded(popup)).toEqual([next, 'https://unrelated.test/same'])
    },
  )
}

// Exercise suspension of the Manifest V3 worker without restarting Chrome
// or clearing the session, as happens while a one-minute timer is running.
async function restartWorker(popup: Page, worker: Worker) {
  const context = popup.context()
  const session = await context.newCDPSession(popup)
  let versionId = ''
  let status = ''
  session.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const version of versions) {
      if (version.scriptURL !== worker.url()) continue
      versionId = version.versionId
      status = version.runningStatus
    }
  })
  try {
    await session.send('ServiceWorker.enable')
    await expect.poll(() => status).toBe('running')
    await session.send('ServiceWorker.stopWorker', { versionId })
    await expect.poll(() => status).toBe('stopped')
    await drainWorker(popup)
    await expect.poll(() => status).toBe('running')
    return context.serviceWorkers().find((w) => w.url() === worker.url())!
  } finally {
    await session.detach()
  }
}

for (const state of ['unchanged', 'different page', 'reactivated', 'same URL reload'] as const) {
  test(
    'worker restart revalidates the original Allow once grant — ' + state,
    async ({ extension: { popup, worker } }) => {
      const { active, target } = await grantOnce(popup)
      const key = 'sleep-once-' + target
      const saved = await popup.evaluate((key) => chrome.storage.session.get(key), key)
      expect(saved).toHaveProperty(key)
      expect(JSON.stringify(saved)).not.toContain('revoke.test')
      if (state !== 'unchanged') {
        // Simulate storage that cannot remove or overwrite the grant until
        // the worker stops. The restarted worker must reject this stale record.
        await rejectRemoval(worker, target, true)
        await worker.evaluate((key) => {
          const session = chrome.storage.session
          const write = session.set.bind(session)
          session.set = (async (items: Record<string, unknown>) => {
            if (key in items) throw Error('Cannot overwrite the grant')
            return write(items)
          }) as typeof session.set
        }, key)
        if (state === 'reactivated') await activateAndReturn(popup, active, target)
        else if (state === 'same URL reload') {
          const loaded = popup
            .context()
            .waitForEvent('response', (r) => r.url() === 'https://revoke.test/first')
          await popup.evaluate((id) => chrome.tabs.reload(id), target)
          await loaded
          await expect
            .poll(() => popup.evaluate((id) => chrome.tabs.get(id), target))
            .toMatchObject({
              status: 'complete',
              autoDiscardable: false,
            })
        } else {
          await popup.evaluate(
            (id) => chrome.tabs.update(id, { url: 'https://revoke.test/second' }),
            target,
          )
          await expect
            .poll(() => popup.evaluate((id) => chrome.tabs.get(id), target))
            .toMatchObject({
              url: 'https://revoke.test/second',
              status: 'complete',
              autoDiscardable: false,
            })
        }
        await drainWorker(popup)
        expect(await popup.evaluate((key) => chrome.storage.session.get(key), key)).toEqual(saved)
      }
      const restarted = await restartWorker(popup, worker)
      await checkAt(popup, restarted, Date.now() + 65_000)
      expect(await discarded(popup)).toEqual(
        state === 'unchanged' ? ['https://revoke.test/first'] : [],
      )
    },
  )
}

test('revoking while a discard is pending takes effect even if deletion fails', async ({
  extension: { popup, worker },
}) => {
  const { target } = await grantOnce(popup)
  const key = 'sleep-once-' + target
  await worker.evaluate(
    async ({ target, key }) => {
      const get = chrome.tabs.get.bind(chrome.tabs)
      chrome.tabs.get = (async (id: number) => {
        const tab = await get(id)
        if (id === target) {
          chrome.tabs.get = get
          await new Promise<void>((resolve) => {
            function revoked(changes: Record<string, chrome.storage.StorageChange>) {
              if (!changes[key] || changes[key].newValue !== null) return
              chrome.storage.session.onChanged.removeListener(revoked)
              resolve()
            }
            chrome.storage.session.onChanged.addListener(revoked)
            void chrome.storage.session.set({ lookupPaused: true })
          })
        }
        return tab
      }) as typeof chrome.tabs.get
    },
    { target, key },
  )
  await popup.evaluate(() => {
    chrome.storage.session.remove = async () => {
      throw Error('Deletion unavailable')
    }
  })
  const checking = checkAt(popup, worker, Date.now() + 65_000)
  await expect
    .poll(() => popup.evaluate(() => chrome.storage.session.get('lookupPaused')))
    .toEqual({ lookupPaused: true })
  await popup.getByRole('button', { name: 'Revoke exception' }).click()
  await checking
  expect(await discarded(popup)).toEqual([])
})

test('all-sites sleep rejects a stale final lookup after a same-URL reload', async ({
  extension: { popup, worker },
}) => {
  const target = await openTab(popup, 'https://reload.test/same')
  await enableAllSites(popup)
  const start = Date.now() + 1_000
  await checkAt(popup, worker, start)
  await worker.evaluate((target) => {
    const get = chrome.tabs.get.bind(chrome.tabs)
    chrome.tabs.get = (async (id: number) => {
      const tab = await get(id)
      if (id === target) {
        chrome.tabs.get = get
        const complete = new Promise<void>((resolve) => {
          function loaded(tabId: number, info: chrome.tabs.OnUpdatedInfo) {
            if (tabId !== id || info.status !== 'complete') return
            chrome.tabs.onUpdated.removeListener(loaded)
            resolve()
          }
          chrome.tabs.onUpdated.addListener(loaded)
        })
        await chrome.tabs.reload(id)
        await complete
        await chrome.storage.session.set({ reloaded: true })
      }
      return tab
    }) as typeof chrome.tabs.get
  }, target)
  await checkAt(popup, worker, start + 300_000)
  expect(await popup.evaluate(() => chrome.storage.session.get('reloaded'))).toEqual({
    reloaded: true,
  })
  expect(await discarded(popup)).toEqual([])
})

test('a stale saved exception cannot match a new page in the same tab and group', async ({
  extension: { popup, worker },
}) => {
  const { target } = await grantOnce(popup)
  const key = 'sleep-once-' + target
  const saved = await popup.evaluate((key) => chrome.storage.session.get(key), key)
  await popup.evaluate(
    (id) => chrome.tabs.update(id, { url: 'https://revoke.test/first#next' }),
    target,
  )
  await expect
    .poll(() => popup.evaluate((id) => chrome.tabs.get(id), target))
    .toMatchObject({
      url: 'https://revoke.test/first#next',
      status: 'complete',
      autoDiscardable: false,
    })
  await expect.poll(() => popup.evaluate((key) => chrome.storage.session.get(key), key)).toEqual({})
  await drainWorker(popup)
  await popup.evaluate((saved) => chrome.storage.session.set(saved), saved)
  await drainWorker(popup)
  await checkAt(popup, worker, Date.now() + 65_000)
  expect(await groupedTimers(popup)).toEqual([])
  expect(await discarded(popup)).toEqual([])
})

test('a failed reset on a delay change preserves the alarm and invalidates earlier grants', async ({
  extension: { popup, worker },
}) => {
  const { target } = await grantOnce(popup)
  await popup.getByRole('button', { name: 'Done' }).click()
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const remove = session.remove.bind(session)
    session.remove = (async (keys: string | string[]) => {
      if ([keys].flat().includes('idleSince')) {
        session.remove = remove
        throw Error('Could not reset timers')
      }
      return remove(keys)
    }) as typeof session.remove
  })
  await groupThenSleep(popup, 5)
  await drainWorker(popup)
  expect(await popup.evaluate(() => chrome.alarms.get('check-idle-tabs'))).toMatchObject({
    periodInMinutes: 1,
  })
  expect(await popup.evaluate(() => chrome.storage.local.get('resetSleepSession'))).toEqual({
    resetSleepSession: true,
  })
  const restarted = await restartWorker(popup, worker)
  await checkAt(popup, restarted, Date.now() + 310_000)
  expect(await discarded(popup)).toEqual([])
  expect(
    await popup.evaluate((id) => chrome.storage.session.get('sleep-once-' + id), target),
  ).toEqual({})
  expect(await popup.evaluate(() => chrome.storage.local.get('resetSleepSession'))).toEqual({})
})
