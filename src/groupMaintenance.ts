import { planCleanup, type Cleanup } from './groupCleanup'
import { ownedGroups, watchGrouping } from './groups'
import { repeatKey } from './platform/repeatSleep'
import { readExceptions } from './platform/sleepExceptions'
import { isWebTab, type MatchMode } from './policy'

// Neither moving nor releasing a tab should revoke a reviewed exception.
async function protectedGroups(tabs: chrome.tabs.Tab[]) {
  const [session, allowed] = await Promise.all([
    chrome.storage.session.get<{ repeatSleepTabs?: Record<number, { group: number }> }>(repeatKey),
    readExceptions(tabs),
  ])
  const ids = new Set(Object.values(session.repeatSleepTabs ?? {}).map((entry) => entry.group))
  for (const tab of tabs) if (tab.id !== undefined && allowed.has(tab.id)) ids.add(tab.groupId)
  return ids
}

export async function previewCleanup(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  mode: MatchMode,
) {
  // Retain the older, unmanaged group when combining it with a new one.
  // Personal tabs must never gain sleep timers from a cleanup.
  const protectedIds = await protectedGroups(tabs)
  const owned = await ownedGroups(groups, true)
  const ordered = groups.toSorted((a, b) => Number(owned.has(a.id)) - Number(owned.has(b.id)))
  return planCleanup(tabs, ordered, mode, protectedIds).filter(
    (action) => !owned.has(action.groups[0]!.id),
  )
}

export interface CleanupRequest {
  action: 'cleanGroups'
  mode: MatchMode
  target: Cleanup
}

type Scope =
  | { windowId: number; navigated?: ReadonlyMap<number, number>; singlesOnly?: boolean }
  | { target: Cleanup }

export async function cleanGroups(mode: MatchMode, scope: Scope, cancelled: () => boolean) {
  const edits = watchGrouping()
  let merged = 0
  const released: number[] = []
  let failed = 0
  let completed = 0
  try {
    const reviewed = 'target' in scope
    const filter = reviewed ? {} : { windowId: scope.windowId }
    const groups = await chrome.tabGroups.query(filter)
    if (!groups.length) return { merged, released, failed, completed }
    const managed = reviewed ? undefined : await ownedGroups(groups)
    if (managed?.size === 0) return { merged, released, failed, completed }
    const tabs = await chrome.tabs.query({ ...filter, windowType: 'normal' })
    let actions: Cleanup[]
    if (reviewed) {
      const current = await previewCleanup(tabs, groups, mode)
      // Recompute the full plan. A new match or a renamed group must not
      // silently change which groups the review would combine.
      actions = current.filter((action) => JSON.stringify(action) === JSON.stringify(scope.target))
    } else {
      actions = planCleanup(
        tabs,
        groups,
        mode,
        await protectedGroups(tabs),
        managed,
        scope.navigated,
        scope.singlesOnly,
      )
    }
    const urls = new Map(tabs.map((tab) => [tab.id, tab.url]))
    for (const action of actions) {
      if (cancelled()) break
      const [first, ...others] = action.groups
      if (!first) continue
      const ids = action.release ?? others.flatMap((source) => source.ids)
      const [id, ...rest] = ids
      if (id === undefined) continue
      try {
        const fresh = await Promise.all(
          action.groups.map(async (source) => {
            const [group, members] = await Promise.all([
              chrome.tabGroups.get(source.id),
              chrome.tabs.query({ groupId: source.id, windowType: 'normal' }),
            ])
            return (
              !group.shared &&
              group.windowId === action.windowId &&
              group.title === source.title &&
              group.color === source.color &&
              members.length === source.ids.length &&
              members.every(
                (tab, i) =>
                  isWebTab(tab) &&
                  tab.id === source.ids[i] &&
                  tab.windowId === group.windowId &&
                  tab.url === urls.get(tab.id),
              )
            )
          }),
        )
        if (
          cancelled() ||
          fresh.includes(false) ||
          action.groups.some(
            (group) =>
              edits.groups.has(group.id) ||
              edits.joinedGroups.has(group.id) ||
              group.ids.some((tab) => edits.tabs.has(tab)),
          )
        )
          continue
        if (action.release) {
          await chrome.tabs.ungroup([id, ...rest])
          released.push(...ids)
        } else {
          await chrome.tabs.group({ groupId: first.id, tabIds: [id, ...rest] })
          merged += ids.length
        }
        completed++
      } catch {
        // Chrome may close or move a group during a scan.
        failed += ids.length
      }
    }
    return { merged, released, failed, completed }
  } finally {
    edits.stop()
  }
}
