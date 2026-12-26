import { preferences } from './storage'
import { sleepBlocker } from '../policy'

// One-time exceptions apply only to the current members of a Tabbed group.
// Never change Chrome's per-tab autoDiscardable flag.
export const exceptionPrefix = 'sleep-once-'
export const exceptionKey = (tabId: number) => exceptionPrefix + tabId

export async function readExceptions(tabs: chrome.tabs.Tab[]) {
  const members = tabs.filter((t) => t.id !== undefined && t.groupId >= 0)
  const saved = await chrome.storage.session.get<Record<string, number>>(
    members.map((t) => exceptionKey(t.id!)),
  )
  return new Set(members.filter((t) => saved[exceptionKey(t.id!)] === t.groupId).map((t) => t.id!))
}

export async function clearExceptions() {
  const keys = await chrome.storage.session.getKeys()
  await chrome.storage.session.remove(keys.filter((key) => key.startsWith(exceptionPrefix)))
}

// Never transfer a click to a different document with the same tab ID.
// Compare URLs only in memory and guard the storage write against tab events.
export async function allowOnce(active: chrome.tabs.Tab, targets: chrome.tabs.Tab[]) {
  const { groupId, windowId } = active
  const entries = targets.map((tab) => [exceptionKey(tab.id!), groupId] as const)
  let interrupted = false
  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    if (
      targets.some((tab) => tab.id === id) &&
      (change.url ||
        change.status === 'loading' ||
        change.groupId !== undefined ||
        change.autoDiscardable !== undefined)
    )
      interrupted = true
  }
  async function matches() {
    const [current, settings] = await Promise.all([
      chrome.tabs.query({ windowId, groupId }),
      preferences.getValue(),
    ])
    return (
      !interrupted &&
      settings.groupSleepMinutes > 0 &&
      current.some((tab) => tab.active && tab.id === active.id) &&
      targets.every((target) =>
        current.some(
          (tab) =>
            tab.id === target.id &&
            tab.url === target.url &&
            tab.lastAccessed === target.lastAccessed &&
            sleepBlocker(tab, settings.protectedHosts) === 'Auto-discard disabled',
        ),
      )
    )
  }
  chrome.tabs.onUpdated.addListener(updated)
  try {
    if (!(await matches())) throw new Error('Tabs changed')
    await chrome.storage.session.set(Object.fromEntries(entries))
    if (!(await matches())) throw new Error('Tabs changed')
  } catch (error) {
    await chrome.storage.session.remove(entries.map(([key]) => key))
    throw error
  } finally {
    chrome.tabs.onUpdated.removeListener(updated)
  }
}
