import { expect, it } from 'vitest'
import { planCleanup } from '../src/groupCleanup'
import { labelPreview } from '../src/groupTitle'

const group = (id: number, title = 'Example', windowId = 1) =>
  ({
    id,
    windowId,
    title,
    shared: false,
    color: 'green',
    collapsed: false,
  }) as chrome.tabGroups.TabGroup
const tab = (id: number, groupId: number, url = 'https://example.com/', windowId = 1) =>
  ({ id, windowId, groupId, index: id - 1, url }) as chrome.tabs.Tab

it('keeps separate windows, hosts and ports apart even when titles match', () => {
  const groups = [group(1), group(2), group(3), group(4, 'Example', 2)]
  const tabs = [
    tab(1, 1),
    tab(2, 1),
    tab(3, 2, 'https://example.de/'),
    tab(4, 2, 'https://example.de/'),
    tab(5, 3, 'https://example.com:8443/'),
    tab(6, 3, 'https://example.com:8443/'),
    tab(7, 4, 'https://example.com/', 2),
    tab(8, 4, 'https://example.com/', 2),
  ]
  const owned = new Map([
    [1, 'example.com'],
    [2, 'example.de'],
    [3, 'example.com:8443'],
    [4, 'example.com'],
  ])
  expect(planCleanup(tabs, groups, 'site', new Set(), owned)).toEqual([])
})
it('skips custom, mixed, shared, pinned and approved groups in preview', () => {
  const groups = [group(1, 'Research'), group(2), { ...group(3), shared: true }, group(4), group(5)]
  const tabs = [
    tab(1, 1),
    tab(2, 2),
    tab(3, 2, 'https://example.org'),
    tab(4, 3),
    tab(5, 4),
    { ...tab(6, 5), pinned: true },
  ]
  expect(planCleanup(tabs, groups, 'site', new Set([4]))).toEqual([])
})
it('only matches generated numbers in a review and never claims the groups automatically', () => {
  const groups = [group(1), group(2, 'Example 2'), group(3, 'Example 2025 work')]
  const tabs = [tab(1, 1), tab(2, 2), tab(3, 3)]
  expect(planCleanup(tabs, groups, 'site', new Set(), new Map())).toEqual([])
  expect(planCleanup(tabs, groups, 'site', new Set())).toMatchObject([
    { groups: [{ id: 1 }, { id: 2 }] },
  ])
})
it('reserves titles across a preview within each window', () => {
  const groups = [
    group(1, 'example.com'),
    group(2, 'example.de'),
    group(3, 'EXAMPLE'),
    group(4, 'example.com', 2),
  ]
  const tabs = [
    tab(1, 1),
    tab(2, 2, 'https://example.de/'),
    tab(3, 3),
    tab(4, 4, 'https://example.com/', 2),
  ]
  expect(labelPreview(groups, tabs).map((x) => x.title)).toEqual([
    'Example 2',
    'Example 3',
    'Example',
  ])
})
it('a navigation in another group cannot eject a manually moved tab', () => {
  const tabs = [tab(1, 1), tab(2, 1), tab(3, 1, 'https://other.test/')]
  const owned = new Map([[1, 'example.com']])
  expect(planCleanup(tabs, [group(1)], 'site', new Set(), owned, new Map([[3, 2]]))).toEqual([])
  expect(planCleanup(tabs, [group(1)], 'site', new Set(), owned, new Map([[3, 1]]))).toMatchObject([
    { release: [3] },
  ])
})
