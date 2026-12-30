import { groupTitle, labelTarget } from './groupTitle'
import { isWebTab, matchKey, type MatchMode } from './policy'

interface Source {
  id: number
  title: string
  color: chrome.tabGroups.TabGroup['color']
  ids: number[]
  position: number
}

export interface Cleanup {
  windowId: number
  host: string
  key: string
  groups: Source[]
  // A merge moves only the other groups into the first. A release only
  // removes group membership. Neither operation closes a tab.
  release?: number[]
}

// An explicit preview may include older site labels. Background maintenance
// requires an ownership record, never a guess based on a group's name.
export function planCleanup(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  mode: MatchMode,
  protectedGroups: Set<number>,
  managed?: Map<number, string>,
  navigated?: ReadonlyMap<number, number>,
  singlesOnly = false,
) {
  const members = new Map<number, chrome.tabs.Tab[]>()
  for (const tab of tabs) {
    if (tab.groupId < 0) continue
    const list = members.get(tab.groupId) ?? []
    list.push(tab)
    members.set(tab.groupId, list)
  }
  const actions: Cleanup[] = []
  const matches = new Map<string, Cleanup>()
  for (const group of groups) {
    if (group.shared || !group.title || protectedGroups.has(group.id)) continue
    const list = members.get(group.id)
    if (!list?.length || !list.every(isWebTab) || list.some((t) => t.windowId !== group.windowId))
      continue
    const host = managed ? managed.get(group.id) : matchKey(list[0]!.url, 'site')
    if (!host) continue
    const base = groupTitle(host)
    if (!managed && group.title !== base && !labelTarget(group, list)) {
      // Only offer numbered labels in the explicit review. They never
      // establish ownership, even if they look like our own labels.
      if (
        !group.title.startsWith(base + ' ') ||
        !/^(?:[2-9]|[1-9]\d+)$/.test(group.title.slice(base.length + 1))
      )
        continue
    }
    const source = {
      id: group.id,
      title: group.title,
      color: group.color,
      ids: list.map((t) => t.id),
      position: list[0]!.index + 1,
    }
    const key = matchKey(list[0]!.url, mode)!
    const target = { windowId: group.windowId, host, key, groups: [source] }
    if (singlesOnly) {
      if (list.length === 1) actions.push({ ...target, release: source.ids })
      continue
    }
    const matchesHost = (tab: chrome.tabs.Tab) => matchKey(tab.url, 'site') === host
    if (!list.every((tab) => matchesHost(tab) && matchKey(tab.url, mode) === key)) {
      if (managed && list.length === 1) {
        actions.push({ ...target, release: source.ids })
        continue
      }
      // Only remove pages we saw navigate away. A hand-added member from
      // another site can be intentional and is never a reason to take over.
      if (!managed || !navigated?.size) continue
      const stable = list.filter((t) => navigated.get(t.id) !== group.id)
      const original = mode === 'site' ? host : matchKey(stable[0]?.url, mode)
      const retain = (tab: chrome.tabs.Tab) =>
        matchesHost(tab) && matchKey(tab.url, mode) === original
      if (!original || !stable.every(retain)) continue
      const departing = list.filter((t) => !retain(t))
      const release = list.length - departing.length < 2 ? source.ids : departing.map((t) => t.id)
      if (release.length) actions.push({ ...target, release })
      continue
    }
    const identity = group.windowId + ':' + key
    const existing = matches.get(identity)
    if (existing) existing.groups.push(source)
    else matches.set(identity, target)
  }
  for (const target of matches.values()) {
    if (target.groups.length > 1) actions.push(target)
    else if (target.groups[0]!.ids.length === 1)
      actions.push({ ...target, release: target.groups[0]!.ids })
  }
  return actions
}
