// Store only group IDs. The popup counts current members so moved, closed
// and ungrouped tabs disappear from the warning.
const prefix = 'automaticGroupWarning-'
const failed = new Set<number>()
let restored = false

export type WarningRequest = { action: 'groupWarnings'; dismiss?: number[] }
export const warningsChanged = 'groupWarningsChanged'

function notify() {
  // A closed popup reads the current warnings when it opens.
  void chrome.runtime.sendMessage({ action: warningsChanged }).catch(() => {})
}

export async function flagGroup(id: number) {
  failed.add(id)
  try {
    await chrome.storage.session.set({ [prefix + id]: true })
  } catch {
    // The same storage fault may prevent both writes. The running worker
    // can still report the failure without blocking other groups.
  }
  notify()
}

export async function groupWarnings(dismiss: number[] = []) {
  // A failed read is not an empty list. Let the popup retry restoration on
  // the next request, retaining any warnings raised by this worker meanwhile.
  if (!restored) {
    try {
      for (const key of await chrome.storage.session.getKeys()) {
        if (key.startsWith(prefix)) failed.add(Number(key.slice(prefix.length)))
      }
      restored = true
    } catch {
      return null
    }
  }
  const remove = dismiss.filter((id) => failed.has(id))
  if (remove.length) {
    // Do not acknowledge dismissal until it survives a worker restart.
    try {
      await chrome.storage.session.remove(remove.map((id) => prefix + id))
    } catch {
      return null
    }
    for (const id of remove) failed.delete(id)
    notify()
  }
  return [...failed]
}
