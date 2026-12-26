import { defineBackground } from 'wxt/utils/define-background'
import { forgetGroup, groupTabs, checkGroupUpdate } from '../groups'
import type { Request, Result } from '../platform/actions'
import { preferences } from '../platform/storage'
import { groupWarnings, restoreGroupWarnings, type WarningRequest } from '../platform/groupWarnings'
import { exceptionKey, exceptionPrefix } from '../platform/sleepExceptions'
import { isWebTab, matchKey } from '../policy'
import { sameTimer, scheduleSleep, sleepAlarm, sleepTabs, trackIdle } from '../sleep'

export default defineBackground(() => {
  // A burst of page loads and a popup click must not create competing groups.
  let pending = Promise.resolve()
  function enqueue<T>(work: () => Promise<T>) {
    const result = pending.then(work)
    pending = result.then(
      () => {},
      (error) => {
        // Chrome may close session storage before it announces the last groups' removal.
        if (error?.message !== 'The browser is shutting down.') {
          console.warn('Tabbed – RAM Saver could not complete a tab operation.')
        }
      },
    )
    return result
  }

  // Invalidate queued and running alarm checks immediately. Scheduling still
  // runs in order, so even a quick off/on clears the old idle timestamps.
  let timerRevision = 0
  let groupingRevision = 0
  const loading = new Map<number, Set<number>>()
  let watchedHosts: readonly string[] = []
  void enqueue(restoreGroupWarnings)
  void enqueue(async () => scheduleSleep(await preferences.getValue()))

  // Coalesce bursts. Events must invalidate a running discard check immediately,
  // but only the queue writes timers. Keep moves even if the tab returns before
  // the next query, including when a sleeping worker was just woken.
  const changes = {
    groups: new Set<number>(),
    members: new Set<number>(),
    revoked: new Set<number>(),
  }
  let navigations = new Map<number, string | undefined>()
  let refreshQueued = false
  function refreshTimers() {
    if (refreshQueued) return
    refreshQueued = true
    void enqueue(async () => {
      refreshQueued = false
      const moved = new Set(changes.members)
      const navigated = navigations
      navigations = new Map()
      const revoke = [...changes.revoked, ...moved]
      changes.members.clear()
      changes.groups.clear()
      changes.revoked.clear()
      const settings = await preferences.getValue()
      if (!settings.groupSleepMinutes) return
      if (revoke.length) await chrome.storage.session.remove(revoke.map(exceptionKey))
      const tabs = await chrome.tabs.query({ windowType: 'normal' })
      await trackIdle(settings, tabs, Date.now(), { moved, navigated })
    })
  }

  chrome.storage.session.onChanged.addListener((events) => {
    for (const [key, event] of Object.entries(events)) {
      if (!key.startsWith(exceptionPrefix)) continue
      if (event.newValue === undefined)
        changes.revoked.add(Number(key.slice(exceptionPrefix.length)))
      refreshTimers()
    }
  })

  preferences.watch((value, previous) => {
    watchedHosts = value.protectedHosts
    if (value.autoGroup !== previous.autoGroup || value.mode !== previous.mode) {
      groupingRevision++
      loading.clear()
    }
    if (sameTimer(value, previous)) {
      if (value.groupSleepMinutes) refreshTimers()
      return
    }
    const revision = ++timerRevision
    void enqueue(async () => {
      // Switching scopes always starts a fresh delay, even on a rapid off/on.
      await scheduleSleep(value, true)
      if (!value.groupSleepMinutes || revision !== timerRevision) return
      if (!previous.groupSleepMinutes || previous.mode !== value.mode) {
        const windows = await chrome.windows.getAll({ windowTypes: ['normal'] })
        for (const win of windows) {
          if (revision !== timerRevision) return
          if (!win.incognito && win.id !== undefined) {
            await groupTabs(win.id, value.mode, { cancelled: () => revision !== timerRevision })
          }
        }
      }
      if (revision === timerRevision) refreshTimers()
    })
  })

  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name !== sleepAlarm) return
    const revision = timerRevision
    void enqueue(async () => {
      const settings = await preferences.getValue()
      if ((settings.autoSleep || settings.groupSleepMinutes) && revision === timerRevision) {
        await sleepTabs(
          settings,
          () => (revision === timerRevision ? watchedHosts : null),
          undefined,
          changes,
        )
      }
    })
  })

  // When many pages load at once, collapse waiting updates into one scan per window.
  function queueMatches(tab: chrome.tabs.Tab) {
    if (tab.status === 'loading' || tab.groupId >= 0 || !isWebTab(tab)) return
    const { windowId, id } = tab
    const waiting = loading.get(windowId)
    if (waiting) {
      waiting.add(id)
      return
    }
    const triggers = new Set([id])
    loading.set(windowId, triggers)
    const revision = groupingRevision
    const cancelled = () => revision !== groupingRevision
    void enqueue(async () => {
      if (cancelled()) return
      loading.delete(windowId)
      const settings = await preferences.getValue()
      if (settings.autoGroup) {
        const result = await groupTabs(windowId, settings.mode, { triggers, cancelled })
        if (result.changed && settings.groupSleepMinutes) refreshTimers()
      }
    })
  }
  chrome.tabs.onCreated.addListener(queueMatches)
  function membershipChanged(id: number) {
    changes.members.add(id)
    refreshTimers()
  }
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (change.groupId !== undefined) {
      if (change.groupId >= 0) changes.groups.add(change.groupId)
      membershipChanged(id)
    } else if (tab.groupId >= 0) {
      // Remember brief mismatches even if a page returns before the scan.
      // Paths and fragments on the same host do not split a website group.
      if (change.url) {
        const site = matchKey(change.url, 'site')
        if (navigations.has(id) && navigations.get(id) !== site) changes.members.add(id)
        navigations.set(id, site)
      }
      if (change.url || change.status === 'loading' || change.autoDiscardable !== undefined)
        changes.revoked.add(id)
      if (change.url || change.pinned !== undefined || change.splitViewId !== undefined) {
        changes.groups.add(tab.groupId)
        refreshTimers()
      } else if (
        change.status ||
        change.audible !== undefined ||
        change.autoDiscardable !== undefined
      ) {
        refreshTimers()
      }
    }
    if (change.url || change.status === 'complete') queueMatches(tab)
  })
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    changes.revoked.add(tabId)
    refreshTimers()
  })
  chrome.tabs.onHighlighted.addListener(refreshTimers)
  chrome.tabs.onDetached.addListener(membershipChanged)
  chrome.tabs.onRemoved.addListener(membershipChanged)
  chrome.tabs.onReplaced.addListener((_added, removed) => {
    // Discard replaces the tab ID without breaking the remaining pair.
    changes.revoked.add(removed)
    refreshTimers()
  })
  chrome.tabGroups.onUpdated.addListener((group) => {
    changes.groups.add(group.id)
    // Chrome emits a blank group update before our naming request. Read
    // ownership at event time, before the queued writes can claim this ID.
    const changed = checkGroupUpdate(group)
    void enqueue(async () => {
      if (await changed) await forgetGroup(group.id)
    })
    refreshTimers()
  })
  chrome.tabGroups.onRemoved.addListener(({ id }) => {
    changes.groups.add(id)
    void enqueue(async () => {
      await groupWarnings([id])
      await forgetGroup(id)
    })
    refreshTimers()
  })

  chrome.runtime.onMessage.addListener(
    (message: Request | WarningRequest, sender, reply: (r: Result | number[] | null) => void) => {
      if (sender.id !== chrome.runtime.id) return false
      if (message?.action === 'groupWarnings') {
        const { dismiss } = message
        if (dismiss !== undefined && (!Array.isArray(dismiss) || !dismiss.every(Number.isInteger)))
          return false
        enqueue(() => groupWarnings(dismiss)).then(reply, () => reply(null))
        return true
      }
      if (
        !Number.isInteger(message?.windowId) ||
        message.windowId < 0 ||
        !['sleep', 'group'].includes(message.action)
      )
        return false
      enqueue(async () => {
        const settings = await preferences.getValue()
        if (message.action === 'sleep')
          return sleepTabs(settings, () => watchedHosts, message.windowId)
        const result = await groupTabs(message.windowId, settings.mode)
        if (result.changed && settings.groupSleepMinutes) refreshTimers()
        return result
      }).then(reply, () => reply(null))
      return true
    },
  )
})
