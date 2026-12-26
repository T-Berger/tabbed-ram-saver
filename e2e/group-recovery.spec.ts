import { expect, type Page, type Worker } from '@playwright/test'
import { test, openTab, groupOf, groupThenSleep, drainWorker } from './fixtures'

test('a late nonmatching member invalidates the grouping destination', async ({
  extension: { popup, worker },
}) => {
  const first = await openTab(popup, 'https://docs.test/first')
  await openTab(popup, 'https://docs.test/second')
  const group = popup.getByRole('button', { name: 'Group by site' })
  await group.click()
  await expect(popup.getByRole('status')).toHaveText('2 tabs grouped.')
  const managed = await groupOf(popup, first)
  const candidate = await openTab(popup, 'https://docs.test/third')
  const other = await openTab(popup, 'https://elsewhere.test/one')
  await worker.evaluate(
    ({ other, managed }) => {
      const query = chrome.tabs.query.bind(chrome.tabs)
      chrome.tabs.query = (async (opts: chrome.tabs.QueryInfo) => {
        const result = await query(opts)
        if (opts.groupId === managed) {
          chrome.tabs.query = query
          await chrome.tabs.group({ groupId: managed, tabIds: other })
        }
        return result
      }) as typeof chrome.tabs.query
    },
    { other, managed },
  )
  await groupThenSleep(popup)
  await drainWorker(popup)
  expect(await groupOf(popup, other)).toEqual(managed)
  expect(await groupOf(popup, candidate)).toEqual(-1)
})

async function failedGroup(popup: Page, worker: Worker) {
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const write = session.set.bind(session)
    session.set = (async (items: Record<string, unknown>) => {
      if (Object.keys(items).some((k) => k.startsWith('tabbed-ram-saver-group-')))
        throw Error('Simulated group metadata failure')
      return write(items)
    }) as typeof session.set
  })
  const a = await openTab(popup, 'https://warn.test/first')
  const b = await openTab(popup, 'https://warn.test/second')
  await groupThenSleep(popup)
  await expect(popup.getByText('Group details not saved')).toBeVisible()
  return [a, b]
}

test('reopening the popup retries a failed first warning read', async ({
  extension: { popup, worker },
}) => {
  await failedGroup(popup, worker)
  await popup.addInitScript(() => {
    if (!chrome.runtime?.sendMessage) return
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = ((message: { action: string }) => {
      if (message.action === 'groupWarnings') {
        chrome.runtime.sendMessage = send
        return Promise.reject(Error('One failed read'))
      }
      return send(message)
    }) as typeof chrome.runtime.sendMessage
  })
  await popup.reload()
  await expect(popup.getByText('3 tabs in this window')).toBeVisible()
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  await expect(popup.getByRole('dialog')).toContainText('Could not save group details for 2 tabs.')
})

test('a different group does not inherit a dismissal error', async ({
  extension: { popup, worker },
}) => {
  const prior = await failedGroup(popup, worker)
  await worker.evaluate(() => {
    const session = chrome.storage.session
    const remove = session.remove.bind(session)
    session.remove = (async (keys: string | string[]) => {
      if ([keys].flat().some((k) => k.startsWith('automaticGroupWarning-'))) {
        session.remove = remove
        throw Error('One failed dismissal')
      }
      return remove(keys)
    }) as typeof session.remove
  })
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const dialog = popup.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Dismiss warning' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await popup.evaluate((ids) => chrome.tabs.remove(ids), prior)
  await expect(dialog).not.toContainText('Could not save group details')
  await openTab(popup, 'https://other-warning.test/first')
  await openTab(popup, 'https://other-warning.test/second')
  await expect(dialog).toContainText('Could not save group details for 2 tabs')
  await expect(dialog.getByRole('alert')).not.toBeVisible({ timeout: 1500 })
})

test('persistent warning read failures offer a working retry', async ({
  extension: { popup, worker },
}) => {
  await failedGroup(popup, worker)
  await popup.addInitScript(() => {
    if (!chrome.runtime?.sendMessage) return
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = ((message: { action: string }) => {
      if (message.action === 'groupWarnings' && !document.body?.hasAttribute('data-recovered'))
        return Promise.resolve(null)
      return send(message)
    }) as typeof chrome.runtime.sendMessage
  })
  await popup.reload()
  await popup.getByRole('button', { name: 'Sleep details' }).click()
  const dialog = popup.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('Could not load group warnings')
  await popup.evaluate(() => document.body.setAttribute('data-recovered', ''))
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect(dialog).toContainText('Could not save group details for 2 tabs.')
  await expect(dialog.getByRole('alert')).not.toBeVisible()
})
