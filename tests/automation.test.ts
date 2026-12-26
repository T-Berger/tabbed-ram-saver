import { describe, expect, it } from 'vitest'
import { matchingGroupIds, planGroups } from '../src/groups'
import { canSleep, observeIdle, resetInterruptedTimers, sleepBlocker } from '../src/policy'

function tab(id: number, patch: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    groupId: -1,
    windowId: 1,
    index: id - 1,
    active: false,
    audible: false,
    discarded: false,
    frozen: false,
    highlighted: false,
    incognito: false,
    pinned: false,
    selected: false,
    status: 'complete',
    url: 'https://example.com/a',
    lastAccessed: 100,
    autoDiscardable: true,
    splitViewId: -1,
    ...patch,
  }
}

describe('observeIdle', () => {
  it('starts on first observation and carries the original time across checks', () => {
    const first = observeIdle([tab(1)], [], {}, 20_000)
    expect(first).toEqual({ 1: 20_000 })
    expect(observeIdle([tab(1)], [], first, 40_000)).toEqual(first)
  })

  it('restarts the timer after reactivation between checks or a clock rollback', () => {
    const tabs = [tab(1, { lastAccessed: 3_600_000 }), tab(2)]
    const result = observeIdle(tabs, [], { 1: 200, 2: 3_620_000 }, 3_610_000)
    expect(result).toEqual({ 1: 3_610_000, 2: 3_610_000 })
  })

  it('drops previous times for active, audible, protected and closed tabs', () => {
    const tabs = [
      tab(1, { active: true }),
      tab(2, { audible: true }),
      tab(3, { url: 'https://protected.example/' }),
    ]
    const previous = { 1: 200, 2: 200, 3: 200, 4: 200 }
    expect(observeIdle(tabs, ['protected.example'], previous, 300)).toEqual({})
  })
})

describe('resetInterruptedTimers', () => {
  it('clears both timers when a pair splits, leaving unrelated groups untouched', () => {
    const idle = { 1: 200, 2: 300, 3: 400, 4: 500 }
    resetInterruptedTimers(idle, { 1: 8, 2: 8, 3: 9, 4: 9 }, new Set([1]))
    expect(idle).toEqual({ 3: 400, 4: 500 })
  })

  it('counts members without timers when deciding whether a pair remains', () => {
    const idle = { 1: 200, 2: 300 }
    resetInterruptedTimers(idle, { 1: 8, 2: 8, 3: 8 }, new Set([1]))
    expect(idle).toEqual({ 2: 300 })
    resetInterruptedTimers(idle, { 2: 8, 3: 8 }, new Set([3]))
    expect(idle).toEqual({})
  })
})

describe('grouped sleep exceptions', () => {
  const blocked = { groupId: 8, autoDiscardable: false }
  const exceptions = new Set([1, 3])

  it('overrides auto-discard only for the specified grouped tab', () => {
    const target = tab(1, blocked)
    const sibling = tab(2, blocked)
    const ungrouped = tab(3, { autoDiscardable: false })
    expect(sleepBlocker(target, [])).toBe('Auto-discard disabled')
    expect(sleepBlocker(target, [], exceptions)).toBeUndefined()
    expect(canSleep(target, [], exceptions)).toBe(true)
    expect(canSleep(sibling, [], exceptions)).toBe(false)
    expect(canSleep(ungrouped, [], exceptions)).toBe(false)
    const tabs = [target, sibling, ungrouped, tab(4)]
    const previous = { 2: 200, 3: 200, 4: 200 }
    expect(observeIdle(tabs, [], previous, 300, exceptions)).toEqual({ 1: 300, 4: 200 })
  })

  it.each<[Partial<chrome.tabs.Tab>, string]>([
    [{ url: 'https://protected.example/' }, 'Keep awake'],
    [{ pinned: true }, 'Pinned'],
    [{ active: true }, 'Active or selected'],
    [{ highlighted: true }, 'Active or selected'],
    [{ audible: true }, 'Playing audio'],
    [{ discarded: true }, 'Already asleep'],
    [{ incognito: true }, 'Private or unavailable'],
    [{ incognito: true, discarded: true }, 'Private or unavailable'],
    [{ status: 'loading' }, 'Loading'],
    [{ pendingUrl: 'https://example.com/next' }, 'Loading'],
    [{ splitViewId: 0 }, 'Split view'],
    [{ url: 'chrome://settings/' }, 'Browser or non-web page'],
  ])('keeps the protection for %j', (patch, reason) => {
    const target = tab(1, { ...blocked, ...patch })
    const hosts = ['protected.example']
    expect(sleepBlocker(target, hosts, exceptions)).toBe(reason)
    expect(canSleep(target, hosts, exceptions)).toBe(false)
    expect(observeIdle([target], hosts, { 1: 200 }, 300, exceptions)).toEqual({})
  })
})

describe('planGroups', () => {
  it('groups all site matches or just exact duplicates, skipping singletons', () => {
    const tabs = [tab(1), tab(2, { url: 'https://example.com/b' }), tab(3)]
    expect(planGroups(tabs, 'site', new Set())).toEqual([{ key: 'example.com', ids: [1, 2, 3] }])
    expect(planGroups(tabs, 'page', new Set())).toEqual([
      { key: 'https://example.com/a', ids: [1, 3] },
    ])
  })

  it('leaves pinned, private and internal tabs out of new groups', () => {
    const tabs = [
      tab(1),
      tab(2, { pinned: true }),
      tab(3, { incognito: true }),
      tab(4, { url: 'chrome://settings/' }),
      tab(5, { url: 'chrome://settings/' }),
    ]
    expect(planGroups(tabs, 'site', new Set())).toEqual([])
  })

  it('never adds to a manual group or moves its members into a new one', () => {
    const tabs = [tab(1, { groupId: 8 }), tab(2), tab(3)]
    expect(planGroups(tabs, 'site', new Set())).toEqual([{ key: 'example.com', ids: [2, 3] }])
  })

  it('adds a single tab only if every managed group member still matches', () => {
    const tabs = [
      tab(1, { groupId: 8 }),
      tab(2, { groupId: 8, url: 'https://example.com/b' }),
      tab(3),
    ]
    const managed = new Set([8])
    expect(planGroups(tabs, 'site', managed)).toEqual([
      { key: 'example.com', ids: [3], groupId: 8 },
    ])
    expect(planGroups(tabs, 'page', managed)).toEqual([])
    expect(planGroups([...tabs, tab(4, { groupId: 8, url: undefined })], 'site', managed)).toEqual(
      [],
    )
  })
})

describe('matchingGroupIds', () => {
  const group: chrome.tabGroups.TabGroup = {
    id: 8,
    windowId: 1,
    title: 'example.com',
    color: 'purple',
    collapsed: false,
    shared: false,
  }
  const managed = new Set([group.id])
  const pair = [tab(1, { groupId: 8, active: true }), tab(2, { groupId: 8 })]

  it('counts an active member, but needs at least two members in the same group', () => {
    const groups = [group, { ...group, id: 9 }]
    const tabs = [...pair, tab(3, { groupId: 9 }), tab(4)]
    expect(matchingGroupIds(tabs, groups, new Set([8, 9]), 'page')).toEqual(new Set([8]))
  })

  it.each(['/b', '/a?query=1', '/a#section'])(
    'compares the full URL in page mode for %s',
    (path) => {
      const tabs = [...pair, tab(3, { groupId: 8, url: 'https://example.com' + path })]
      expect(matchingGroupIds(tabs, [group], managed, 'site')).toEqual(managed)
      expect(matchingGroupIds(tabs, [group], managed, 'page')).toEqual(new Set())
    },
  )

  it('requires an owned, unshared group whose title and window still match', () => {
    expect(matchingGroupIds(pair, [group], new Set(), 'site')).toEqual(new Set())
    expect(matchingGroupIds(pair, [], managed, 'site')).toEqual(new Set())
    for (const patch of [{ shared: true }, { title: 'Research' }, { windowId: 2 }]) {
      expect(matchingGroupIds(pair, [{ ...group, ...patch }], managed, 'site')).toEqual(new Set())
    }
  })

  it.each([
    { windowId: 2 },
    { url: 'https://sub.example.com/a' },
    { url: 'chrome://settings/' },
    { pinned: true },
    { incognito: true },
    { splitViewId: 4 },
  ])('rejects the entire group when a third member has %j', (patch) => {
    const tabs = [...pair, tab(3, { groupId: 8, ...patch })]
    expect(matchingGroupIds(tabs, [group], managed, 'site')).toEqual(new Set())
  })
})
