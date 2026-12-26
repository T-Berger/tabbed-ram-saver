import { preferences } from './storage'
import { sleepBlocker } from '../policy'

// One-time exceptions apply only to the current members of a Tabbed group.
// Never change Chrome's per-tab autoDiscardable flag.
export const exceptionPrefix = 'sleep-once-'
export const exceptionKey = (tabId: number) => exceptionPrefix + tabId
export const resetKey = 'resetSleepSession'

// If session storage cannot record an invalidation at all, leave one bit
// outside it. A same-URL reload can otherwise look identical after eviction.
export function requireSleepReset() {
  return chrome.storage.local.set({ [resetKey]: true })
}

export async function sleepResetPending() {
  return (await chrome.storage.local.get(resetKey))[resetKey] === true
}

// A worker can be stopped between a failed cleanup and the next alarm.
// Validate the activation and page again without storing the URL itself.
type Grant = { nonce: string; fingerprint: string }

async function fingerprint(tab: chrome.tabs.Tab, nonce: string) {
  const data = JSON.stringify([nonce, tab.id, tab.groupId, tab.lastAccessed, tab.url])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

export async function readExceptions(tabs: chrome.tabs.Tab[]) {
  const members = tabs.filter(
    (t) => t.id !== undefined && t.groupId >= 0 && t.autoDiscardable === false,
  )
  const allowed = new Set<number>()
  if (!members.length) return allowed
  const saved = await chrome.storage.session.get<Record<string, Grant | null>>(
    members.map((t) => exceptionKey(t.id!)),
  )
  await Promise.all(
    members.map(async (tab) => {
      const grant = saved[exceptionKey(tab.id!)]
      if (grant?.nonce && grant.fingerprint === (await fingerprint(tab, grant.nonce)))
        allowed.add(tab.id!)
    }),
  )
  return allowed
}

export async function revokeExceptions(keys: string[]) {
  if (!keys.length) return
  const session = chrome.storage.session
  try {
    await session.remove(keys)
  } catch {
    // Invalidate even if deletion is unavailable. A failed cleanup after
    // this write leaves only inert entries, including across worker restarts.
    try {
      await session.set(Object.fromEntries(keys.map((key) => [key, null])))
    } catch (error) {
      await requireSleepReset()
      throw error
    }
    await session.remove(keys).catch(() => {})
  }
}

export async function clearExceptions() {
  const keys = await chrome.storage.session.getKeys()
  await revokeExceptions(keys.filter((key) => key.startsWith(exceptionPrefix)))
}

// Never transfer a click to a different document with the same tab ID.
// Guard both the asynchronous fingerprint and storage write against tab events.
export async function allowOnce(active: chrome.tabs.Tab, targets: chrome.tabs.Tab[]) {
  const { groupId, windowId } = active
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
    const entries = await Promise.all(
      targets.map(async (tab) => {
        const nonce = crypto.randomUUID()
        return [
          exceptionKey(tab.id!),
          { nonce, fingerprint: await fingerprint(tab, nonce) },
        ] as const
      }),
    )
    if (!(await matches())) throw new Error('Tabs changed')
    await chrome.storage.session.set(Object.fromEntries(entries))
    if (!(await matches())) throw new Error('Tabs changed')
  } catch (error) {
    await revokeExceptions(targets.map((tab) => exceptionKey(tab.id!)))
    throw error
  } finally {
    chrome.tabs.onUpdated.removeListener(updated)
  }
}
