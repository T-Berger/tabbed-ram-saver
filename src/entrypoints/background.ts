import { defineBackground } from 'wxt/utils/define-background'
import { registerBadge } from '../badge'
import { forgetGroup, groupTabs, checkGroupUpdate, checkJoinedSite } from '../groups'
import { cleanGroups, type CleanupRequest } from '../groupMaintenance'
import type { Request, Result } from '../platform/actions'
import { preferences } from '../platform/storage'
import { groupWarnings, type WarningRequest } from '../platform/groupWarnings'
import {
  changeRepeat,
  checkRepeatGroup,
  restoreRepeat,
  refreshRecovery,
  type RepeatRequest,
} from '../platform/repeatSleep'
import {
  exceptionKey,
  exceptionPrefix,
  requireSleepReset,
  resetKey,
  revokeExceptions,
} from '../platform/sleepExceptions'
import { isWebTab, matchKey } from '../policy'
import {
  forgetPageTimers,
  recoverSleepSession,
  sameTimer,
  scheduleSleep,
  sleepAlarm,
  sleepTabs,
  trackIdle,
} from '../sleep'

export default defineBackground(() => {
  registerBadge()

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
  void enqueue(async () => scheduleSleep(await preferences.getValue()))
  void enqueue(recoverSleepSession)

  // Coalesce bursts. Events must invalidate a running discard check immediately,
  // but only the queue writes timers. Keep moves even if the tab returns before
  // the next query, including when a sleeping worker was just woken.
  const changes = {
    groups: new Set<number>(),
    pendingEdits: new Map<number, number>(),
    members: new Set<number>(),
    revoked: new Set<number>(),
    pages: new Set<number>(),
  }
  let navigations = new Map<number, string | undefined>()
  // A queued refresh can consume general invalidations while a manual
  // command is pending, including a reload at the exact same address.
  const manualRequests = new Set<Set<number>>()
  let replacementPending = false
  let refreshQueued = false
  function refreshTimers() {
    if (refreshQueued) return
    refreshQueued = true
    void enqueue(async () => {
      refreshQueued = false
      const replaced = replacementPending
      replacementPending = false
      const moved = new Set(changes.members)
      const pages = new Set(changes.pages)
      const navigated = navigations
      navigations = new Map()
      const revoke = [...changes.revoked, ...moved]
      changes.members.clear()
      changes.groups.clear()
      changes.revoked.clear()
      changes.pages.clear()
      try {
        const settings = await preferences.getValue()
        if (settings.autoSleep) {
          await forgetPageTimers(pages)
        } else if (settings.groupSleepMinutes) {
          await revokeExceptions(revoke.map(exceptionKey))
          const tabs = await chrome.tabs.query({ windowType: 'normal' })
          await trackIdle(settings, tabs, Date.now(), { moved, pages, navigated, replaced })
        }
      } catch (error) {
        // Keep invalidations live until a successful refresh. A later event or
        // alarm retries the batch without spinning during a storage outage.
        replacementPending ||= replaced
        for (const id of revoke) changes.revoked.add(id)
        for (const id of pages) changes.pages.add(id)
        for (const id of moved) changes.members.add(id)
        for (const id of navigated.keys()) changes.members.add(id)
        if (pages.size || revoke.length) await requireSleepReset()
        throw error
      }
    })
  }

  // Register at script evaluation time so Chrome starts us when it restores
  // a session, even before a tab event or the first periodic alarm.
  let browserStartup = false
  chrome.runtime.onStartup.addListener(() => {
    browserStartup = true
    refreshTimers()
  })
  // Chromium started with --load-extension reinstalls the unpacked build on
  // each launch instead of sending onStartup. A fresh install has no saved
  // approvals. Neither re-enabling an extension nor an update is an install.
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') browserStartup = true
  })
  const startupRevision = timerRevision
  void enqueue(async () => {
    if (
      await restoreRepeat(
        () => timerRevision !== startupRevision,
        () => browserStartup,
      )
    )
      refreshTimers()
  })

  chrome.storage.local.onChanged.addListener((events) => {
    if (events[resetKey]?.newValue === true) {
      timerRevision++
    }
  })

  chrome.storage.session.onChanged.addListener((events) => {
    for (const [key, event] of Object.entries(events)) {
      if (!key.startsWith(exceptionPrefix)) continue
      // A null marker revokes just as immediately as a successful deletion.
      if (event.newValue == null) changes.revoked.add(Number(key.slice(exceptionPrefix.length)))
      refreshTimers()
    }
  })

  // Chrome sends separate events when a page moves out and back, or a
  // group moves between windows. Wait for the gesture to finish, then
  // recheck membership on the same queue as grouping and sleep.
  const maintenance = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; navigated: Map<number, number> }
  >()
  function queueCleanup(windowId: number, tabId?: number, groupId?: number) {
    const previous = maintenance.get(windowId)
    clearTimeout(previous?.timer)
    const navigated = previous?.navigated ?? new Map<number, number>()
    if (tabId !== undefined) {
      if (groupId !== undefined) navigated.set(tabId, groupId)
      else navigated.delete(tabId)
    }
    const revision = groupingRevision
    const timer = setTimeout(() => {
      void enqueue(async () => {
        if (maintenance.get(windowId)?.timer !== timer) return
        maintenance.delete(windowId)
        const settings = await preferences.getValue()
        if (revision !== groupingRevision) return
        const { released } = await cleanGroups(
          settings.mode,
          { windowId, navigated, singlesOnly: !settings.autoGroup },
          () => revision !== groupingRevision,
        )
        // A fast navigation can finish before cleanup releases the tab.
        // Retry only those navigations, never a user's explicit ungroup.
        if (!settings.autoGroup || !navigated.size) return
        for (const id of released) {
          if (!navigated.has(id)) continue
          const tab = await chrome.tabs.get(id).catch(() => undefined)
          if (revision !== groupingRevision) return
          if (tab?.windowId === windowId) queueMatches(tab)
        }
      })
    }, 400)
    maintenance.set(windowId, { timer, navigated })
  }

  preferences.watch((value, previous) => {
    watchedHosts = value.protectedHosts
    if (value.autoGroup !== previous.autoGroup || value.mode !== previous.mode) {
      groupingRevision++
      loading.clear()
      for (const { timer } of maintenance.values()) clearTimeout(timer)
      maintenance.clear()
      if (value.autoGroup) {
        void enqueue(async () => {
          for (const win of await chrome.windows.getAll({ windowTypes: ['normal'] })) {
            if (!win.incognito && win.id !== undefined) queueCleanup(win.id)
          }
        })
      }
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

  let followUp: ReturnType<typeof setTimeout> | undefined
  function checkSleep() {
    clearTimeout(followUp)
    if (changes.revoked.size || changes.pages.size || changes.members.size) refreshTimers()
    const revision = timerRevision
    void enqueue(async () => {
      await recoverSleepSession()
      const settings = await preferences.getValue()
      if ((settings.autoSleep || settings.groupSleepMinutes) && revision === timerRevision) {
        const { nextCheckAt } = await sleepTabs(
          settings,
          () => (revision === timerRevision ? watchedHosts : null),
          undefined,
          changes,
        )
        // A second tab can be due just after the first. Keep the durable
        // Chrome alarm as a fallback if the worker shuts down before then.
        // Re-run all checks on fresh state, never retain a discard target.
        if (nextCheckAt !== undefined && revision === timerRevision) {
          clearTimeout(followUp)
          followUp = setTimeout(
            () => {
              if (revision === timerRevision) checkSleep()
            },
            Math.max(0, nextCheckAt - Date.now()) + 100,
          )
        }
      }
    })
  }
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === sleepAlarm) checkSleep()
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
  function joinedGroup(tab: chrome.tabs.Tab) {
    changes.groups.add(tab.groupId)
    const host = matchKey(tab.pendingUrl ?? tab.url, 'site')
    if (host) void enqueue(() => checkJoinedSite(tab.groupId, host))
  }
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.groupId >= 0) {
      joinedGroup(tab)
      refreshTimers()
    } else queueMatches(tab)
  })
  function membershipChanged(id: number) {
    // A prior queued refresh may consume the general changes before the click runs.
    for (const pages of manualRequests) pages.add(id)
    changes.members.add(id)
    refreshTimers()
  }
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    // Both sleep modes must invalidate a pending discard even on reload,
    // when the tab ID, URL and last activation can all stay the same.
    if (change.url || change.status === 'loading') {
      for (const pages of manualRequests) pages.add(id)
      changes.pages.add(id)
      refreshTimers()
    }
    if (change.groupId !== undefined) {
      if (change.groupId >= 0) joinedGroup(tab)
      queueCleanup(tab.windowId, id)
      membershipChanged(id)
    } else if (tab.groupId >= 0) {
      if (change.autoDiscardable !== undefined) changes.members.add(id)
      // Remember brief mismatches even if a page returns before the scan.
      // Paths and fragments on the same host do not split a website group.
      if (change.url) {
        queueCleanup(tab.windowId, id, tab.groupId)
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
  chrome.tabs.onMoved.addListener(() => {
    void enqueue(refreshRecovery)
  })
  chrome.tabs.onDetached.addListener((id, info) => {
    membershipChanged(id)
    queueCleanup(info.oldWindowId, id)
  })
  chrome.tabs.onRemoved.addListener((id, info) => {
    membershipChanged(id)
    if (!info.isWindowClosing) queueCleanup(info.windowId, id)
  })
  chrome.tabs.onReplaced.addListener((_added, removed) => {
    // Even an unapproved sibling is part of the stored group identity.
    // Refresh its ID without resetting the remaining pair's timers.
    replacementPending = true
    changes.revoked.add(removed)
    refreshTimers()
  })
  chrome.tabGroups.onUpdated.addListener((group) => {
    changes.groups.add(group.id)
    // An earlier queued scan may clear the transient group set before this
    // edit reaches the queue. Block all intervening alarms until it settles.
    const pending = changes.pendingEdits
    pending.set(group.id, (pending.get(group.id) ?? 0) + 1)
    // Chrome emits a blank group update before our naming request. Read
    // ownership at event time, before the queued writes can claim this ID.
    const changed = checkGroupUpdate(group).then(
      (edited) => ({ edited }),
      () => null,
    )
    void enqueue(async () => {
      try {
        const status = await changed
        if (!status) throw new Error('Group ownership unavailable')
        if (status.edited) await forgetGroup(group.id)
        await checkRepeatGroup(group)
      } catch {
        await requireSleepReset()
      } finally {
        const remaining = (pending.get(group.id) ?? 1) - 1
        if (remaining > 0) pending.set(group.id, remaining)
        else pending.delete(group.id)
      }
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
    (
      message:
        Request | WarningRequest | RepeatRequest | CleanupRequest | { action: 'repeatReady' },
      sender,
      reply: (r: Result | number[] | number | null) => void,
    ) => {
      if (sender.id !== chrome.runtime.id) return false
      if (message?.action === 'cleanGroups') {
        if (sender.url !== chrome.runtime.getURL('existing-groups.html')) return false
        const revision = groupingRevision
        enqueue(async () => {
          const settings = await preferences.getValue()
          if (settings.mode !== message.mode || revision !== groupingRevision) return null
          const result = await cleanGroups(
            settings.mode,
            { target: message.target },
            () => revision !== groupingRevision,
          )
          return result.completed
        }).then(reply, () => reply(null))
        return true
      }
      if (message?.action === 'repeatReady') {
        enqueue(async () => 1).then(reply, () => reply(null))
        return true
      }
      if (
        message?.action === 'enableRepeat' ||
        message?.action === 'stopRepeat' ||
        message?.action === 'shortenNames'
      ) {
        if (sender.url !== chrome.runtime.getURL('existing-groups.html')) return false
        if (message.action === 'stopRepeat') timerRevision++
        const revision = timerRevision
        enqueue(async () => {
          await recoverSleepSession()
          // A rename can land while the preview's group and member reads
          // are in flight. Never overwrite an edit waiting behind this command.
          const count = await changeRepeat(
            message,
            (id) =>
              revision !== timerRevision || (id !== undefined && changes.pendingEdits.has(id)),
          )
          refreshTimers()
          return count
        }).then(reply, () => reply(null))
        return true
      }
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
      const pages = new Set<number>()
      if (message.action === 'sleep') manualRequests.add(pages)
      const revision = groupingRevision
      enqueue(async () => {
        const settings = await preferences.getValue()
        if (message.action === 'sleep')
          return sleepTabs(
            settings,
            () => watchedHosts,
            message.windowId,
            { ...changes, pages },
            message.targets,
          )
        const result = await groupTabs(message.windowId, settings.mode)
        if (revision !== groupingRevision) return result
        try {
          const cleanup = await cleanGroups(
            settings.mode,
            { windowId: message.windowId },
            () => revision !== groupingRevision,
          )
          result.changed += cleanup.merged
          result.failed += cleanup.failed
        } catch {
          // A failed cleanup must not erase the results of native grouping.
          result.failed++
        }
        if (result.changed && settings.groupSleepMinutes) refreshTimers()
        return result
      })
        .finally(() => manualRequests.delete(pages))
        .then(reply, () => reply(null))
      return true
    },
  )
})
