import { managedMatches, stillMatches } from './groups'
import type { Request } from './platform/actions'
import { recoveryKey } from './platform/repeatRecovery'
import { preferences, type Settings } from './platform/storage'
import { repeatKey, repeatMatches, stillRepeats, followDiscard } from './platform/repeatSleep'
import {
  clearExceptions,
  exceptionKey,
  readExceptions,
  requireSleepReset,
  resetKey,
  revokeExceptions,
  sleepResetPending,
} from './platform/sleepExceptions'
import { canSleep, matchKey, observeIdle, resetInterruptedTimers, type IdleTimes } from './policy'

export const sleepAlarm = 'check-idle-tabs'

async function clearSleepSession() {
  await chrome.storage.local.remove(recoveryKey)
  await chrome.storage.session.remove(['idleSince', 'idleGroups', repeatKey, 'repeatPeers'])
  await clearExceptions()
  await chrome.storage.local.remove(resetKey)
}

// Never resume a session with uncertain timers or one-time permissions.
// Keep the marker until both cleanups have succeeded.
export async function recoverSleepSession() {
  if (await sleepResetPending()) await clearSleepSession()
}

export function sameTimer(a: Settings, b: Settings) {
  if (a.groupSleepMinutes || b.groupSleepMinutes) {
    return a.groupSleepMinutes === b.groupSleepMinutes && a.mode === b.mode
  }
  return a.autoSleep === b.autoSleep && (!a.autoSleep || a.minutes === b.minutes)
}

export async function scheduleSleep(settings: Settings, reset = false) {
  const enabled = settings.autoSleep || settings.groupSleepMinutes > 0
  if (reset || !enabled) {
    try {
      await clearSleepSession()
    } catch {
      // The next alarm must retry cleanup before applying the new delay.
      await requireSleepReset()
    }
  }
  if (!enabled) {
    await chrome.alarms.clear(sleepAlarm)
  } else if (reset || !(await chrome.alarms.get(sleepAlarm))) {
    await chrome.alarms.create(sleepAlarm, { periodInMinutes: 1 })
  }
}

// All-sites mode samples eligibility on its normal alarm. Forget the previous
// page immediately, without rescanning every window on each page load.
export async function forgetPageTimers(pages: Set<number>) {
  if (!pages.size) return
  const { idleSince } = await chrome.storage.session.get<{ idleSince?: IdleTimes }>('idleSince')
  if (!idleSince) return
  let changed = false
  for (const id of pages) {
    if (idleSince[id] === undefined) continue
    delete idleSince[id]
    changed = true
  }
  if (changed) await chrome.storage.session.set({ idleSince })
}

// Track a grouped tab only after grouping succeeds. A previous group or the
// all-tabs timer must never donate idle time to a newly grouped tab.
export async function trackIdle(
  settings: Settings,
  tabs: chrome.tabs.Tab[],
  now: number,
  interruptions?: {
    moved: Set<number>
    pages: Set<number>
    navigated: ReadonlyMap<number, string | undefined>
    replaced?: boolean
  },
) {
  const grouped = settings.groupSleepMinutes > 0
  const matches = grouped ? await managedMatches(tabs, settings.mode) : undefined
  const { idleSince, idleGroups, repeatPeers } = await chrome.storage.session.get<{
    idleSince: IdleTimes
    idleGroups: Record<number, number>
    repeatPeers: Record<number, number>
  }>({ idleSince: {}, idleGroups: {}, repeatPeers: {} })
  if (grouped && interruptions) {
    const { moved, pages, navigated } = interruptions
    for (const id of pages) delete idleSince[id]
    // New pages get a fresh delay. Reset their siblings only if the
    // configured match broke, including after a quick navigation back.
    for (const tab of tabs) {
      if (tab.id === undefined || !navigated.has(tab.id)) continue
      if (settings.mode === 'page' || navigated.get(tab.id) !== matchKey(tab.url, 'site'))
        moved.add(tab.id)
    }
    resetInterruptedTimers(idleSince, { ...repeatPeers, ...idleGroups }, moved)
  }
  const repeating = grouped ? await repeatMatches(tabs, settings, interruptions) : undefined
  const peers: Record<number, number> = {}
  const currentGroups: Record<number, number> = {}
  const candidates = matches
    ? tabs.filter((tab) => {
        if (tab.id === undefined) return false
        // A non-enrolled sibling can complete a pair but cannot inherit its timer.
        if (!matches.has(tab.groupId) && !repeating?.ids.has(tab.id)) {
          if (repeating?.groups.has(tab.groupId)) peers[tab.id] = tab.groupId
          return false
        }
        if (idleGroups[tab.id] !== tab.groupId) delete idleSince[tab.id]
        currentGroups[tab.id] = tab.groupId
        return true
      })
    : tabs
  const exceptions = grouped ? await readExceptions(candidates) : undefined
  repeating?.ids.forEach((id) => exceptions?.add(id))
  const idle = observeIdle(candidates, settings.protectedHosts, idleSince, now, exceptions)
  await chrome.storage.session.set({
    idleSince: idle,
    idleGroups: currentGroups,
    repeatPeers: peers,
  })
  let nextCheckAt: number | undefined
  if (grouped) {
    // Align the shared check with the earliest grouped deadline. Otherwise
    // a check just before the first minute could mean nearly two minutes.
    const delay = settings.groupSleepMinutes * 60_000
    let next = Infinity
    for (const since of Object.values(idle)) {
      if (since + delay > now) next = Math.min(next, since + delay)
    }
    if (next <= now + 60_000) {
      if (next < now + 30_000) nextCheckAt = next
      const current = await chrome.alarms.get(sleepAlarm)
      // Never postpone an imminent alarm during a burst of page loads.
      if (!current || current.scheduledTime > now + 30_000) {
        await chrome.alarms.create(sleepAlarm, {
          when: Math.max(now + 30_000, next) + 100,
          periodInMinutes: 1,
        })
      }
    }
  }
  return { idle, exceptions, repeating: repeating?.ids, nextCheckAt }
}

export async function sleepTabs(
  settings: Settings,
  currentProtections: () => readonly string[] | null,
  windowId?: number,
  changes?: {
    groups: Set<number>
    pendingEdits: Map<number, number>
    members: Set<number>
    revoked: Set<number>
    pages: Set<number>
  },
  targets?: Request['targets'],
) {
  const tabs = await chrome.tabs.query({
    windowType: 'normal',
    ...(windowId === undefined ? {} : { windowId }),
  })
  const automatic = windowId === undefined
  const manual = new Map(targets?.map((t) => [t.id, t]))
  const grouped = automatic && settings.groupSleepMinutes > 0
  const now = Date.now()
  const cutoff = now - (grouped ? settings.groupSleepMinutes : settings.minutes) * 60_000
  const tracked = automatic ? await trackIdle(settings, tabs, now) : undefined
  const exceptions = tracked?.exceptions
  // Keep the original and replacement IDs until the sweep ends. A sibling
  // can close while tabs.get() is pending, even after it has gone to sleep.
  const membership = new Map<number, number>()
  if (grouped) {
    for (const tab of tabs) {
      if (tab.id !== undefined && tab.groupId >= 0) membership.set(tab.id, tab.groupId)
    }
  }
  function groupChanged(groupId: number) {
    if (!changes) return false
    if (changes.groups.has(groupId) || changes.pendingEdits.has(groupId)) return true
    for (const id of changes.members) {
      if (membership.get(id) === groupId) return true
    }
    return false
  }

  let changed = 0
  let failed = 0
  for (const tab of tabs) {
    if (tab.id === undefined || !canSleep(tab, settings.protectedHosts, exceptions)) continue
    if (!automatic) {
      const target = manual.get(tab.id)
      if (!target || target.url !== tab.url || target.lastAccessed !== tab.lastAccessed) continue
    }
    const since = tracked?.idle[tab.id]
    if (tracked && (since === undefined || since > cutoff)) continue
    try {
      const repeat = tracked?.repeating?.has(tab.id)
      if (
        grouped &&
        (groupChanged(tab.groupId) ||
          !(repeat ? await stillRepeats(tab) : await stillMatches(tab.groupId, settings.mode)))
      )
        continue
      const latest = await preferences.getValue()
      if (automatic && !sameTimer(settings, latest)) break
      // Read tab state last. The watcher also catches settings changes while
      // this lookup is pending. No await belongs between these guards and discard.
      const current = await chrome.tabs.get(tab.id)
      const protectedHosts = currentProtections()
      if (protectedHosts === null) break
      if (
        current.windowId !== tab.windowId ||
        current.url !== tab.url ||
        (!automatic &&
          (current.lastAccessed !== tab.lastAccessed ||
            current.groupId !== tab.groupId ||
            changes?.members.has(tab.id))) ||
        changes?.pages.has(tab.id) ||
        (grouped && (current.groupId !== tab.groupId || groupChanged(tab.groupId))) ||
        (grouped && changes?.revoked.has(tab.id)) ||
        (repeat && current.autoDiscardable !== tab.autoDiscardable) ||
        (since !== undefined && current.lastAccessed > since) ||
        !canSleep(current, [...latest.protectedHosts, ...protectedHosts], exceptions)
      )
        continue
      const result = await chrome.tabs.discard(tab.id)
      if (result?.discarded) {
        changed++
        if (grouped && result.id !== undefined) membership.set(result.id, tab.groupId)
        if (repeat || !automatic) await followDiscard(tab.id, result, changes?.members)
        else if (exceptions?.has(tab.id)) await revokeExceptions([exceptionKey(tab.id)])
      } else failed++
    } catch {
      failed++
    }
  }
  return { changed, failed, nextCheckAt: tracked?.nextCheckAt }
}
