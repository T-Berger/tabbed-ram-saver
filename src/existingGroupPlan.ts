import { matchingGroupIds } from './groups'
import { sleepBlocker } from './policy'

export type ExistingScope = 'site' | 'all'

// This preview never claims a group. A foreground member can complete a site
// pair, but only eligible background members can receive a one-time grant.
export function existingGroupPlan(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  protectedHosts: readonly string[],
  scope: ExistingScope,
  hosts?: Map<number, string>,
): chrome.tabs.Tab[] {
  const windows = new Map(
    groups.filter((g) => !g.shared && g.id >= 0 && g.windowId >= 0).map((g) => [g.id, g.windowId]),
  )
  const ids = new Set(windows.keys())
  const eligible = scope === 'all' ? ids : matchingGroupIds(tabs, groups, hosts ?? ids, 'site')

  return tabs.filter((tab) => {
    if (!eligible.has(tab.groupId) || windows.get(tab.groupId) !== tab.windowId) return false
    const reason = sleepBlocker(tab, protectedHosts)
    return reason === undefined || reason === 'Auto-discard disabled'
  })
}
