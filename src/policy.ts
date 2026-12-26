export type MatchMode = 'site' | 'page'

export function matchKey(url: string | undefined, mode: MatchMode): string | undefined {
  if (!url) return
  const page = URL.parse(url)
  if (page && (page.protocol === 'https:' || page.protocol === 'http:')) {
    return mode === 'site' ? page.host : page.href
  }
  return undefined
}

// A bare host has no scheme to establish a default port. Preserve explicit
// :443 (including suggestions from an HTTP tab) by parsing it as HTTP.
export function protectedHost(input: string): string | undefined {
  const value = input.trim()
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value)
  const scheme = /^[^/?#]+:0*443(?:[/?#]|$)/.test(value) ? 'http://' : 'https://'
  const url = hasScheme ? value : scheme + value
  const authority = url.slice(url.indexOf('://') + 3).split(/[/?#]/, 1)[0]
  if (!authority || /[\s@\\]/.test(authority)) return
  const host = matchKey(url, 'site')
  if (!host || host.includes('%')) return
  return host
}

function webBlocker(tab: chrome.tabs.Tab) {
  if (tab.id === undefined || tab.id < 0 || tab.incognito) return 'Private or unavailable'
  if (tab.pinned) return 'Pinned'
  if ((tab.splitViewId ?? -1) >= 0) return 'Split view'
  if (tab.pendingUrl) return 'Loading'
  if (!matchKey(tab.url, 'site')) return 'Browser or non-web page'
  return undefined
}

export function isWebTab(tab: chrome.tabs.Tab): tab is chrome.tabs.Tab & { id: number } {
  return !webBlocker(tab)
}

// Keep the explanation in the popup and the check in the worker identical.
export function sleepBlocker(
  tab: chrome.tabs.Tab,
  protectedHosts: readonly string[],
  exceptions?: ReadonlySet<number>,
) {
  if (tab.incognito) return 'Private or unavailable'
  if (tab.discarded) return 'Already asleep'
  if (tab.active || tab.highlighted) return 'Active or selected'
  const reason = webBlocker(tab)
  if (reason) return reason
  if (tab.audible) return 'Playing audio'
  if (tab.status !== 'complete') return 'Loading'
  if (protectedHosts.includes(matchKey(tab.url, 'site')!)) return 'Keep awake'
  if (tab.autoDiscardable === false && !(tab.groupId >= 0 && exceptions?.has(tab.id!)))
    return 'Auto-discard disabled'
  return undefined
}

export function canSleep(
  tab: chrome.tabs.Tab,
  protectedHosts: readonly string[],
  exceptions?: ReadonlySet<number>,
) {
  return !sleepBlocker(tab, protectedHosts, exceptions)
}

export type IdleTimes = Record<number, number>

// Chrome reports only the new group. The previous scan also records active
// and protected members so losing the other half of a pair resets both tabs.
export function resetInterruptedTimers(
  idle: IdleTimes,
  membership: Record<number, number>,
  moved: ReadonlySet<number>,
) {
  if (!moved.size) return
  const remaining = new Map<number, number>()
  const affected = new Set<number>()
  for (const [id, group] of Object.entries(membership)) {
    if (moved.has(Number(id))) {
      delete idle[Number(id)]
      affected.add(group)
    } else {
      remaining.set(group, (remaining.get(group) ?? 0) + 1)
    }
  }
  for (const [id, group] of Object.entries(membership)) {
    if (affected.has(group) && (remaining.get(group) ?? 0) < 2) delete idle[Number(id)]
  }
}

// lastAccessed marks activation, which can be hours before the tab goes into
// the background. Start timing when we first see it eligible for sleep.
export function observeIdle(
  tabs: chrome.tabs.Tab[],
  protectedHosts: readonly string[],
  previous: IdleTimes,
  now: number,
  exceptions?: ReadonlySet<number>,
): IdleTimes {
  const next: IdleTimes = {}
  for (const tab of tabs) {
    if (tab.id === undefined || !canSleep(tab, protectedHosts, exceptions)) continue
    const since = previous[tab.id]
    next[tab.id] = since && since >= tab.lastAccessed && since <= now ? since : now
  }
  return next
}
