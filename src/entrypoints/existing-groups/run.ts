import { labelPreview } from '@/groupTitle'
import { previewCleanup, type CleanupRequest } from '@/groupMaintenance'
import type { Cleanup } from '@/groupCleanup'
import { existingGroupPlan, type ExistingScope } from '@/existingGroupPlan'
import { reviewHosts } from '@/groups'
import { preferences } from '@/platform/storage'
import { matchKey, sleepBlocker, type IdleTimes } from '@/policy'

// This review lives only in its own extension window. Closing the window cancels
// the run. Never give ownership of a user's groups to the automatic grouper.
export async function reviewGroups(
  signal: AbortSignal,
  invalidate: (reason: 'settings' | 'timers') => void,
) {
  const interrupted = new Set<number>()
  const edited = new Set<number>()
  const membership = new Map<number, number>()
  const sites = new Map<number, string | undefined>()
  let latestTimers: IdleTimes | undefined
  let reviewed: chrome.tabs.Tab[] = []
  function timersChanged(changes: Record<string, chrome.storage.StorageChange>) {
    if (!changes.idleSince) return
    const timers = (changes.idleSince.newValue as IdleTimes | undefined) ?? {}
    latestTimers = timers
    // Never leave a fresh countdown visible for a tab that acquired a
    // separate timer after the snapshot (for example via Allow once).
    if (reviewed.some((t) => !interrupted.has(t.id!) && timers[t.id!] !== undefined))
      invalidate('timers')
  }
  function interrupt(id: number) {
    interrupted.add(id)
  }
  function activated({ tabId }: chrome.tabs.OnActivatedInfo) {
    interrupt(tabId)
  }
  function highlighted({ tabIds }: chrome.tabs.OnHighlightedInfo) {
    tabIds.forEach(interrupt)
  }
  // A pair that breaks and reforms must not keep the original deadline.
  function departed(id: number) {
    interrupt(id)
    const previous = membership.get(id)
    if (previous !== undefined) edited.add(previous)
  }
  function joined({ groupId }: { groupId?: number }) {
    if (groupId !== undefined && groupId >= 0) edited.add(groupId)
  }
  function replaced(added: number, removed: number) {
    // Discard can replace a tab without breaking the group. Never transfer
    // permission, but keep watching its replacement on behalf of siblings.
    interrupt(removed)
    const group = membership.get(removed)
    if (group !== undefined) membership.set(added, group)
  }
  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    joined(change)
    if (
      change.groupId !== undefined ||
      change.pinned !== undefined ||
      change.splitViewId !== undefined ||
      (change.url !== undefined && matchKey(change.url, 'site') !== sites.get(id))
    )
      departed(id)
    if (
      change.url !== undefined ||
      change.status === 'loading' ||
      change.groupId !== undefined ||
      change.autoDiscardable !== undefined ||
      change.pinned !== undefined ||
      change.audible !== undefined ||
      change.splitViewId !== undefined ||
      change.discarded !== undefined
    )
      interrupt(id)
  }
  function groupUpdated(group: chrome.tabGroups.TabGroup) {
    edited.add(group.id)
  }
  const unwatch = preferences.watch(() => invalidate('settings'))
  chrome.storage.session.onChanged.addListener(timersChanged)
  chrome.tabs.onActivated.addListener(activated)
  chrome.tabs.onHighlighted.addListener(highlighted)
  chrome.tabs.onUpdated.addListener(updated)
  chrome.tabs.onDetached.addListener(departed)
  chrome.tabs.onRemoved.addListener(departed)
  chrome.tabs.onCreated.addListener(joined)
  chrome.tabs.onReplaced.addListener(replaced)
  chrome.tabGroups.onUpdated.addListener(groupUpdated)
  chrome.tabGroups.onRemoved.addListener(groupUpdated)
  signal.addEventListener(
    'abort',
    () => {
      unwatch()
      chrome.storage.session.onChanged.removeListener(timersChanged)
      chrome.tabs.onActivated.removeListener(activated)
      chrome.tabs.onHighlighted.removeListener(highlighted)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onDetached.removeListener(departed)
      chrome.tabs.onRemoved.removeListener(departed)
      chrome.tabs.onCreated.removeListener(joined)
      chrome.tabs.onReplaced.removeListener(replaced)
      chrome.tabGroups.onUpdated.removeListener(groupUpdated)
      chrome.tabGroups.onRemoved.removeListener(groupUpdated)
    },
    { once: true },
  )

  const [settings, tabs, groups, timers] = await Promise.all([
    preferences.getValue(),
    chrome.tabs.query({ windowType: 'normal' }),
    chrome.tabGroups.query({}),
    chrome.storage.session.get<{ idleSince?: IdleTimes }>('idleSince'),
  ])
  const members = tabs.filter((t) => t.groupId >= 0 && !t.incognito)
  for (const tab of members) {
    if (tab.id === undefined) continue
    membership.set(tab.id, tab.groupId)
    sites.set(tab.id, matchKey(tab.url, 'site'))
    if (interrupted.has(tab.id)) edited.add(tab.groupId)
  }
  const { groupSleepMinutes: minutes, protectedHosts } = settings
  const hosts = await reviewHosts(groups)
  const idleSince = latestTimers ?? timers.idleSince ?? {}
  // An already timed tab can complete a pair for an untimed sibling.
  // Filter it out only after checking the complete group.
  const untimed = (tab: chrome.tabs.Tab) => idleSince[tab.id!] === undefined
  const site = existingGroupPlan(members, groups, protectedHosts, 'site', hosts).filter(untimed)
  const eligible = existingGroupPlan(members, groups, protectedHosts, 'all')
  const all = eligible.filter(untimed)
  reviewed = all
  const originals = new Map(groups.map((g) => [g.id, g]))

  async function run(scope: ExistingScope, deadline: number) {
    const targets = scope === 'all' ? all : site
    let asleep = 0
    let failed = 0
    // Each tab must have stayed eligible for the entire countdown. The review
    // never expands to include new tabs, new pages or newly unprotected tabs.
    for (const tab of targets) {
      if (!minutes || signal.aborted || Date.now() < deadline) break
      const id = tab.id!
      if (interrupted.has(id) || edited.has(tab.groupId)) continue
      try {
        const [latest, group, currentMembers] = await Promise.all([
          preferences.getValue(),
          chrome.tabGroups.get(tab.groupId),
          chrome.tabs.query({ groupId: tab.groupId, windowId: tab.windowId }),
        ])
        if (latest.groupSleepMinutes !== minutes || latest.mode !== settings.mode) {
          invalidate('settings')
          break
        }
        const original = originals.get(tab.groupId)
        if (
          !original ||
          original.title !== group.title ||
          original.color !== group.color ||
          !existingGroupPlan(currentMembers, [group], latest.protectedHosts, scope, hosts).some(
            (t) => t.id === id,
          )
        )
          continue
        const current = await chrome.tabs.get(id)
        const reason = sleepBlocker(current, latest.protectedHosts)
        if (
          signal.aborted ||
          interrupted.has(id) ||
          edited.has(tab.groupId) ||
          current.windowId !== tab.windowId ||
          current.groupId !== tab.groupId ||
          current.url !== tab.url ||
          current.lastAccessed !== tab.lastAccessed ||
          current.autoDiscardable !== tab.autoDiscardable ||
          (reason && reason !== 'Auto-discard disabled')
        )
          continue
        const result = await chrome.tabs.discard(id)
        if (result?.discarded) asleep++
        else failed++
      } catch {
        failed++
      }
    }
    return { asleep, failed, skipped: targets.length - asleep - failed }
  }
  const cleanup = await previewCleanup(tabs, groups, settings.mode)
  async function applyCleanup(target: Cleanup) {
    if (signal.aborted || !cleanup.includes(target)) throw new Error('Review changed')
    const changed = await chrome.runtime.sendMessage<CleanupRequest, number | null>({
      action: 'cleanGroups',
      mode: settings.mode,
      target,
    })
    if (changed !== 1) throw new Error('Review changed')
  }
  return {
    minutes,
    cleanup,
    windows: [...new Set(tabs.map((tab) => tab.windowId))],
    applyCleanup,
    site,
    all,
    run,
    labels: labelPreview(groups, tabs),
    grouped: members.length,
    alreadyAsleep: members.filter((t) => t.discarded).length,
    alreadyTimed: eligible.length - all.length,
  }
}

export type Review = Awaited<ReturnType<typeof reviewGroups>>
