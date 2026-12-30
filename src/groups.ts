import { flagGroup } from './platform/groupWarnings'
import { availableTitle, groupTitle } from './groupTitle'
import { isWebTab, matchKey, type MatchMode } from './policy'

export interface Batch {
  key: string
  ids: number[]
  groupId?: number
}

// Called with one normal window at a time. Never move a tab out of a personal group.
// Only extend our own groups while *all* the members still match.
export function planGroups(
  tabs: chrome.tabs.Tab[],
  mode: MatchMode,
  managed: Set<number>,
): Batch[] {
  const batches = new Map<string, Batch>()
  const existing = new Map<number, Set<string | undefined>>()
  for (const tab of tabs) {
    const key = isWebTab(tab) ? matchKey(tab.url, mode) : undefined
    if (tab.groupId >= 0) {
      if (!managed.has(tab.groupId)) continue
      const members = existing.get(tab.groupId) ?? new Set()
      members.add(key)
      existing.set(tab.groupId, members)
    } else if (key && tab.id !== undefined) {
      const batch = batches.get(key) ?? { key, ids: [] }
      batch.ids.push(tab.id)
      batches.set(key, batch)
    }
  }
  for (const [groupId, members] of existing) {
    if (members.size !== 1) continue
    const [key] = members
    const batch = key && batches.get(key)
    if (batch && batch.groupId === undefined) batch.groupId = groupId
  }
  return [...batches.values()].filter((b) => b.groupId !== undefined || b.ids.length > 1)
}

const colors = ['purple', 'blue', 'green', 'orange', 'pink', 'cyan', 'yellow', 'red'] as const
const ownerKey = (id: number) => 'tabbed-ram-saver-group-' + id
export const reviewLabelKey = (id: number) => 'review-label-' + id

export async function forgetGroup(id: number) {
  await chrome.storage.session.remove([ownerKey(id), reviewLabelKey(id)])
}

type GroupRecord = { title: string; color: chrome.tabGroups.TabGroup['color']; host?: string }

// Chrome reports membership changes separately from later navigations. Use the
// site at the time of the join to respect a deliberately mixed group.
export async function checkJoinedSite(groupId: number, host: string) {
  const key = ownerKey(groupId)
  const saved = await chrome.storage.session.get<Record<string, GroupRecord>>(key)
  const record = saved[key]
  if (record && (record.host ?? record.title) !== host) await forgetGroup(groupId)
}

function groupEdited(group: chrome.tabGroups.TabGroup, record: GroupRecord) {
  return group.shared || record.title !== (group.title ?? '') || record.color !== group.color
}

export async function checkGroupUpdate(group: chrome.tabGroups.TabGroup) {
  const key = ownerKey(group.id)
  const saved = await chrome.storage.session.get<Record<string, GroupRecord>>(key)
  const labelKey = reviewLabelKey(group.id)
  const labels = await chrome.storage.session.get<Record<string, GroupRecord>>(labelKey)
  if (labels[labelKey] && groupEdited(group, labels[labelKey]))
    await chrome.storage.session.remove(labelKey)
  return saved[key] && groupEdited(group, saved[key])
}

export async function ownedGroups(groups: chrome.tabGroups.TabGroup[], readOnly = false) {
  const saved = await chrome.storage.session.get<Record<string, GroupRecord>>(
    groups.map((g) => ownerKey(g.id)),
  )
  const managed = new Map<number, string>()
  for (const group of groups) {
    const record = saved[ownerKey(group.id)]
    if (!record) continue
    if (!groupEdited(group, record)) {
      managed.set(group.id, record.host ?? record.title)
    } else if (!readOnly) {
      await forgetGroup(group.id)
    }
  }
  return managed
}

// Only an unchanged label set by Tabbed can substitute a short name for
// a host in a new consent prompt. This never grants group ownership.
export async function reviewHosts(groups: chrome.tabGroups.TabGroup[]) {
  const saved = await chrome.storage.session.get<Record<string, GroupRecord>>(
    groups.flatMap((g) => [ownerKey(g.id), reviewLabelKey(g.id)]),
  )
  const hosts = new Map<number, string>()
  for (const group of groups) {
    const record = saved[ownerKey(group.id)] ?? saved[reviewLabelKey(group.id)]
    if (record?.host && !groupEdited(group, record)) hosts.set(group.id, record.host)
    else if (group.title) hosts.set(group.id, group.title)
  }
  return hosts
}

// Only intact, matching groups may participate in automatic grouped sleep.
// An active member can complete a pair even though it must stay awake itself.
export function matchingGroupIds(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  managed: Set<number> | Map<number, string>,
  mode: MatchMode,
): Set<number> {
  const members = new Map<number, chrome.tabs.Tab[]>()
  for (const tab of tabs) {
    if (!managed.has(tab.groupId)) continue
    const list = members.get(tab.groupId) ?? []
    list.push(tab)
    members.set(tab.groupId, list)
  }
  const eligible = new Set<number>()
  for (const group of groups) {
    const list = members.get(group.id)
    if (group.shared || !list || list.length < 2) continue
    const key = matchKey(list[0]?.url, mode)
    // Display labels are deliberately lossy. Only verified metadata may
    // substitute a full hostname for the literal title of a personal group.
    const host = managed instanceof Map ? managed.get(group.id) : group.title
    if (
      key &&
      list.every(
        (tab) =>
          tab.windowId === group.windowId &&
          isWebTab(tab) &&
          matchKey(tab.url, 'site') === host &&
          matchKey(tab.url, mode) === key,
      )
    )
      eligible.add(group.id)
  }
  return eligible
}

export async function managedMatches(tabs: chrome.tabs.Tab[], mode: MatchMode) {
  const groups = await chrome.tabGroups.query({})
  return matchingGroupIds(tabs, groups, await ownedGroups(groups), mode)
}

export async function stillMatches(groupId: number, mode: MatchMode) {
  const [group, tabs] = await Promise.all([
    chrome.tabGroups.get(groupId),
    chrome.tabs.query({ groupId }),
  ])
  return matchingGroupIds(tabs, [group], await ownedGroups([group]), mode).has(groupId)
}

interface AutomaticGrouping {
  triggers?: Set<number>
  cancelled: () => boolean
}

// The worker queue serializes Tabbed commands, but Chrome can still deliver
// user edits during a lookup. Watch only for the lifetime of this scan.
export function watchGrouping() {
  const tabs = new Set<number>()
  const groups = new Set<number>()
  const expected = new Map<number, GroupRecord>()
  // A tab joining an existing group may be missing from the pending member query.
  // Keep joins separate from edits so our own new groups can still be claimed.
  const joinedGroups = new Set<number>()
  function joined({ groupId }: { groupId?: number }) {
    if (groupId !== undefined && groupId >= 0) joinedGroups.add(groupId)
  }
  function moved(id: number) {
    tabs.add(id)
  }
  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    joined(change)
    if (
      change.groupId !== undefined ||
      change.url ||
      change.pinned !== undefined ||
      change.splitViewId !== undefined
    )
      moved(id)
  }
  function created(group: chrome.tabGroups.TabGroup) {
    // Chrome announces its own initial color and a blank title before naming.
    expected.set(group.id, { title: '', color: group.color })
  }
  function edited(group: chrome.tabGroups.TabGroup) {
    const record = expected.get(group.id)
    if (!record || groupEdited(group, record)) groups.add(group.id)
  }
  chrome.tabs.onCreated.addListener(joined)
  chrome.tabs.onUpdated.addListener(updated)
  chrome.tabs.onRemoved.addListener(moved)
  chrome.tabs.onDetached.addListener(moved)
  chrome.tabGroups.onCreated.addListener(created)
  chrome.tabGroups.onUpdated.addListener(edited)
  return {
    tabs,
    groups,
    expected,
    joinedGroups,
    stop() {
      chrome.tabs.onCreated.removeListener(joined)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(moved)
      chrome.tabs.onDetached.removeListener(moved)
      chrome.tabGroups.onCreated.removeListener(created)
      chrome.tabGroups.onUpdated.removeListener(edited)
    },
  }
}

// A user may already have edited this new group before Chrome returned
// its ID. Only claim the original, untouched batch.
async function claimGroup(
  id: number,
  windowId: number,
  batch: Batch,
  mode: MatchMode,
  record: GroupRecord,
  edits: ReturnType<typeof watchGrouping>,
) {
  const original = edits.expected.get(id)
  if (!original || edits.groups.has(id)) return
  // Joining the new group generated one membership event per tab. Take
  // a fresh snapshot and guard against any further changes during it.
  for (const member of batch.ids) edits.tabs.delete(member)
  edits.joinedGroups.delete(id)
  const [group, members, windowGroups] = await Promise.all([
    chrome.tabGroups.get(id),
    chrome.tabs.query({ groupId: id }),
    chrome.tabGroups.query({ windowId }),
  ])
  const intended = new Set(batch.ids)
  if (
    groupEdited(group, original) ||
    edits.groups.has(id) ||
    edits.joinedGroups.has(id) ||
    group.windowId !== windowId ||
    members.some(
      (tab) =>
        !isWebTab(tab) ||
        !intended.has(tab.id) ||
        edits.tabs.has(tab.id) ||
        matchKey(tab.url, mode) !== batch.key,
    )
  )
    return
  // A tab may have closed while Chrome was creating the group. Don't
  // leave the other page in an unmanaged, untitled singleton.
  if (members.length === 1) {
    await chrome.tabs.ungroup(members[0]!.id!)
    return 'released'
  }
  if (members.length !== intended.size) return
  record.title = availableTitle(
    record.title,
    windowGroups.map((g) => g.title),
  )
  edits.expected.set(id, record)
  const named = await chrome.tabGroups.update(id, record)
  if (!named) throw new Error('Group update failed')
  if (groupEdited(named, record) || edits.groups.has(id)) return
  await chrome.storage.session.set({
    [ownerKey(id)]: { ...record, host: matchKey(members[0]?.url, 'site') },
  })
  if (edits.groups.has(id)) await forgetGroup(id)
  return 'grouped'
}

export async function groupTabs(windowId: number, mode: MatchMode, automatic?: AutomaticGrouping) {
  const edits = watchGrouping()
  try {
    return await applyGroups(windowId, mode, edits, automatic)
  } finally {
    edits.stop()
  }
}

async function applyGroups(
  windowId: number,
  mode: MatchMode,
  edits: ReturnType<typeof watchGrouping>,
  automatic?: AutomaticGrouping,
) {
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({ windowId, windowType: 'normal' }),
    chrome.tabGroups.query({ windowId }),
  ])
  // Expanding or collapsing a group does not change its ownership.
  for (const group of groups) {
    edits.expected.set(group.id, { title: group.title ?? '', color: group.color })
  }
  const managed = await ownedGroups(groups)
  const byId = new Map(groups.map((group) => [group.id, group]))
  for (const tab of tabs) {
    // A group can be down to one tab that has since navigated elsewhere.
    if (managed.has(tab.groupId) && managed.get(tab.groupId) !== matchKey(tab.url, 'site')) {
      managed.delete(tab.groupId)
    }
  }
  const batches = planGroups(tabs, mode, new Set(managed.keys()))
  let changed = 0
  let failed = 0
  let detailsFailed = 0
  let nextColor = groups.length
  for (const batch of batches) {
    if (automatic?.cancelled()) break
    const triggers = automatic?.triggers
    if (triggers && !batch.ids.some((id) => triggers.has(id))) continue
    try {
      // Tabs may have moved or navigated while earlier groups were created.
      const current = await Promise.all(batch.ids.map((id) => chrome.tabs.get(id)))
      if (
        current.some(
          (tab) =>
            tab.windowId !== windowId ||
            tab.groupId >= 0 ||
            !isWebTab(tab) ||
            matchKey(tab.url, mode) !== batch.key,
        )
      )
        continue
      const [first, ...others] = batch.ids
      if (first === undefined) continue
      const tabIds: [number, ...number[]] = [first, ...others]
      // Check for edits and cancellation again just before each native request.
      if (automatic?.cancelled()) break
      if (tabIds.some((id) => edits.tabs.has(id))) continue
      if (batch.groupId === undefined) {
        const title = groupTitle(matchKey(current[0]?.url, 'site')!)
        const color = colors[nextColor++ % colors.length]!
        const id = await chrome.tabs.group({ createProperties: { windowId }, tabIds })
        // Chrome already grouped these tabs. A naming or ownership write
        // failure must not count them as skipped or undo the native group.
        try {
          const outcome = await claimGroup(id, windowId, batch, mode, { title, color }, edits)
          if (outcome === 'released') continue
        } catch {
          detailsFailed += tabIds.length
          if (automatic) await flagGroup(id)
        }
      } else {
        const [group, members] = await Promise.all([
          chrome.tabGroups.get(batch.groupId),
          chrome.tabs.query({ groupId: batch.groupId }),
        ])
        if (
          edits.groups.has(group.id) ||
          edits.joinedGroups.has(group.id) ||
          tabIds.some((id) => edits.tabs.has(id)) ||
          group.shared ||
          group.windowId !== windowId ||
          group.title !== byId.get(group.id)?.title ||
          managed.get(group.id) !== matchKey(current[0]?.url, 'site') ||
          group.color !== byId.get(group.id)?.color ||
          members.length === 0 ||
          members.some(
            (tab) =>
              !isWebTab(tab) || edits.tabs.has(tab.id) || matchKey(tab.url, mode) !== batch.key,
          )
        )
          continue
        if (automatic?.cancelled()) break
        await chrome.tabs.group({ groupId: group.id, tabIds })
      }
      changed += tabIds.length
    } catch {
      // A closing tab or a drag in progress shouldn't block unrelated matches.
      failed += batch.ids.length
    }
  }
  return { changed, failed, detailsFailed }
}
