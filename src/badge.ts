// Chrome scopes action overrides to a tab. Each window displays the action
// for its own active tab, even while a different window has focus.
async function updateBadges() {
  const tabs = await chrome.tabs.query({ windowType: 'normal' })
  const counts = new Map<number, number>()
  for (const { windowId, discarded, incognito } of tabs) {
    if (discarded && !incognito) counts.set(windowId, (counts.get(windowId) ?? 0) + 1)
  }

  const writes: Promise<void>[] = []
  for (const { id: tabId, windowId, active, incognito } of tabs) {
    if (!active || incognito || tabId === undefined || tabId < 0) continue
    const count = counts.get(windowId) ?? 0
    const title = `Tabbed – RAM Saver (${count} ${count === 1 ? 'tab' : 'tabs'} asleep)`
    writes.push(
      chrome.action.setBadgeText({ tabId, text: count ? String(count) : '' }),
      chrome.action.setTitle({ tabId, title }),
    )
  }
  // An active tab can disappear during the query. Wait for every surviving
  // window's updates to settle before rendering the next snapshot.
  await Promise.allSettled(writes)
}

export function registerBadge() {
  void Promise.allSettled([
    chrome.action.setBadgeBackgroundColor({ color: '#4328BE' }),
    chrome.action.setBadgeTextColor({ color: '#FFFFFF' }),
  ])

  let pending = false
  let dirty = false
  async function refresh() {
    dirty = true
    if (pending) return
    pending = true
    while (dirty) {
      dirty = false
      try {
        await updateBadges()
      } catch {
        // A new tab event will retry a failed query.
        console.warn('Tabbed – RAM Saver could not refresh the toolbar count.')
      }
    }
    pending = false
  }

  chrome.tabs.onCreated.addListener(refresh)
  chrome.tabs.onRemoved.addListener(refresh)
  chrome.tabs.onReplaced.addListener(refresh)
  chrome.tabs.onActivated.addListener(refresh)
  chrome.tabs.onAttached.addListener(refresh)
  chrome.tabs.onDetached.addListener(refresh)
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    // Navigation can reset per-tab action overrides.
    if (change.discarded !== undefined || (tab.active && change.status)) void refresh()
  })
  void refresh()
}
