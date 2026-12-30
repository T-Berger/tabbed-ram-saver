import { afterEach, expect, it, vi } from 'vitest'
import { registerBadge } from '../src/badge'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  const event = () => ({ addListener: vi.fn() })
  const tabs = {
    query: vi.fn(),
    onCreated: event(),
    onRemoved: event(),
    onReplaced: event(),
    onActivated: event(),
    onAttached: event(),
    onDetached: event(),
    onUpdated: event(),
  }
  const action = {
    setBadgeBackgroundColor: vi.fn(),
    setBadgeTextColor: vi.fn(),
    setBadgeText: vi.fn(),
    setTitle: vi.fn(),
  }
  vi.stubGlobal('chrome', { tabs, action })
  return { tabs, action }
}

it('counts discarded tabs separately for each active normal tab and clears an empty count', async () => {
  const { tabs, action } = setup()
  tabs.query.mockResolvedValue([
    { windowId: 1, id: 11, active: true },
    { windowId: 1, id: 12, discarded: true },
    { windowId: 1, id: 13, discarded: true },
    { windowId: 2, id: 21, active: true },
    { windowId: 2, id: 22, discarded: false, autoDiscardable: false },
    { windowId: 3, id: 31, active: true, incognito: true },
    { windowId: 3, id: 32, discarded: true, incognito: true },
    { windowId: 4, active: true },
  ])
  registerBadge()
  await vi.waitFor(() => expect(action.setBadgeText).toHaveBeenCalledTimes(2))
  expect(tabs.query).toHaveBeenCalledWith({ windowType: 'normal' })
  expect(action.setBadgeText).toHaveBeenCalledWith({ tabId: 11, text: '2' })
  expect(action.setBadgeText).toHaveBeenCalledWith({ tabId: 21, text: '' })
  expect(action.setTitle).toHaveBeenCalledWith({
    tabId: 11,
    title: 'Tabbed – RAM Saver (2 tabs asleep)',
  })
})

it('coalesces a burst while a tab disappears mid-write, then renders the latest count', async () => {
  const { tabs, action } = setup()
  const asleep = { windowId: 1, id: 12, discarded: true }
  tabs.query
    .mockResolvedValueOnce([{ windowId: 1, id: 11, active: true }])
    .mockResolvedValueOnce([{ windowId: 1, id: 13, active: true }, asleep])
  let reject!: (e: Error) => void
  action.setBadgeText.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail
    }),
  )
  registerBadge()
  await vi.waitFor(() => expect(action.setBadgeText).toHaveBeenCalledOnce())
  tabs.onUpdated.addListener.mock.calls[0]![0](12, { discarded: true }, asleep)
  tabs.onReplaced.addListener.mock.calls[0]![0](13, 11)
  expect(tabs.query).toHaveBeenCalledOnce()
  reject(new Error('No tab with id 11'))
  await vi.waitFor(() =>
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 13, text: '1' }),
  )
  expect(tabs.query).toHaveBeenCalledTimes(2)
  expect(action.setTitle).toHaveBeenLastCalledWith({
    tabId: 13,
    title: 'Tabbed – RAM Saver (1 tab asleep)',
  })
})
