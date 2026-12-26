import { describe, expect, it } from 'vitest'
import { existingGroupPlan } from '../src/existingGroupPlan'

const group: chrome.tabGroups.TabGroup = {
  id: 8,
  windowId: 1,
  title: 'example.com',
  color: 'green',
  collapsed: false,
  shared: false,
}

function tab(id: number, patch: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    groupId: group.id,
    windowId: group.windowId,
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
    url: 'https://example.com/' + id,
    lastAccessed: 100,
    autoDiscardable: false,
    splitViewId: -1,
    ...patch,
  }
}

describe('existingGroupPlan', () => {
  it('counts an active sibling toward a site pair without granting it sleep or changing Chrome flags', () => {
    const blocked = Object.freeze(tab(2))
    const tabs = [tab(1, { active: true }), blocked]
    expect(existingGroupPlan(tabs, [group], [], 'site')).toEqual([blocked])
    expect(blocked.autoDiscardable).toBe(false)
  })

  it('requires an explicit all-groups choice to include custom, mixed or singleton groups', () => {
    const a = tab(1, { autoDiscardable: true })
    const b = tab(2, { url: 'https://other.example/' })
    const custom = { ...group, title: 'Research' }
    expect(existingGroupPlan([a], [group], [], 'site')).toEqual([])
    expect(existingGroupPlan([a, b], [group], [], 'site')).toEqual([])
    expect(existingGroupPlan([a, tab(2)], [custom], [], 'site')).toEqual([])
    expect(existingGroupPlan([a], [custom], [], 'all')).toEqual([a])
    expect(existingGroupPlan([a, b], [custom], [], 'all')).toEqual([a, b])
  })

  it.each(['site', 'all'] as const)(
    'rejects shared, missing and cross-window groups in %s mode',
    (scope) => {
      const pair = [tab(1), tab(2)]
      expect(existingGroupPlan(pair, [{ ...group, shared: true }], [], scope)).toEqual([])
      expect(existingGroupPlan(pair, [], [], scope)).toEqual([])
      expect(existingGroupPlan(pair, [{ ...group, windowId: 2 }], [], scope)).toEqual([])
      expect(existingGroupPlan([tab(1, { groupId: -1 })], [group], [], scope)).toEqual([])
    },
  )

  it('honors other sleep protections even with auto-discard disabled', () => {
    const protectedTabs = [
      tab(1, { active: true }),
      tab(2, { highlighted: true }),
      tab(3, { audible: true }),
      tab(4, { discarded: true }),
      tab(5, { pinned: true }),
      tab(6, { incognito: true }),
      tab(7, { splitViewId: 1 }),
      tab(8, { status: 'loading' }),
      tab(9, { url: 'chrome://settings/' }),
      tab(10, { url: 'https://keep.test/' }),
    ]
    expect(existingGroupPlan(protectedTabs, [group], ['keep.test'], 'all')).toEqual([])
  })
})
