import { matchingGroupIds, reviewHosts, reviewLabelKey } from '../groups'
import { availableTitle, labelTarget, type LabelTarget } from '../groupTitle'
import { matchKey } from '../policy'
import { preferences, type Settings } from './storage'
import { requireSleepReset } from './sleepExceptions'

import {
  type Entries,
  type RepeatEntry as Entry,
  matchRecovery,
  persistRepeat,
  savedRecovery,
} from './repeatRecovery'

// A group record here never grants auto-group ownership or covers new members.
export const repeatKey = 'repeatSleepTabs'
export type RepeatRequest =
  | {
      action: 'enableRepeat'
      targets: { id: number; group: number; window: number; host: string }[]
      minutes: number
    }
  | { action: 'stopRepeat' }
  | { action: 'shortenNames'; targets: LabelTarget[] }

async function readEntries(): Promise<Entries> {
  const saved = await chrome.storage.session.get<{ repeatSleepTabs?: Entries }>(repeatKey)
  return saved.repeatSleepTabs ?? {}
}

// Only the serialized worker queue writes this key. An uncertain revocation
// must prevent the next alarm from reusing the old approvals.
async function save(entries: Entries) {
  try {
    await remember(entries)

    await chrome.storage.session.set({ [repeatKey]: entries })
  } catch (error) {
    await requireSleepReset()
    throw error
  }
  return Object.keys(entries).length
}

function sameGroup(group: chrome.tabGroups.TabGroup, entry: Entry) {
  return (
    !group.shared &&
    group.id === entry.group &&
    group.windowId === entry.window &&
    group.color === entry.color &&
    group.title === (entry.title ?? entry.host)
  )
}

function sameTab(tab: chrome.tabs.Tab, entry: Entry) {
  return (
    tab.windowId === entry.window &&
    tab.groupId === entry.group &&
    !tab.incognito &&
    tab.autoDiscardable === (entry.autoDiscardable ?? false) &&
    matchKey(tab.url, 'site') === entry.host
  )
}

async function snapshot() {
  const [settings, tabs, groups, entries] = await Promise.all([
    preferences.getValue(),
    chrome.tabs.query({ windowType: 'normal' }),
    chrome.tabGroups.query({}),
    readEntries(),
  ])
  const matching = matchingGroupIds(tabs, groups, await reviewHosts(groups), 'site')
  const candidates =
    settings.groupSleepMinutes && settings.mode === 'site'
      ? tabs.filter(
          (t) =>
            t.id !== undefined &&
            !entries[t.id] &&
            t.discarded &&
            t.autoDiscardable === false &&
            !t.active &&
            !t.highlighted &&
            !t.audible &&
            matching.has(t.groupId) &&
            !settings.protectedHosts.includes(matchKey(t.url, 'site')!),
        )
      : []
  return { entries, candidates, groups, tabs, minutes: settings.groupSleepMinutes }
}

// Repeat approvals can outlive a pair in this session. Use their approved
// hosts for both the worker and the review, even after labels were shortened.
function repeatGroups(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  entries: Entries,
) {
  const hosts = new Map(Object.values(entries).map((entry) => [entry.group, entry.host]))
  return matchingGroupIds(tabs, groups, hosts, 'site')
}

async function remember(entries: Entries) {
  const [settings, tabs, groups] = await Promise.all([
    preferences.getValue(),
    chrome.tabs.query({ windowType: 'normal' }),
    chrome.tabGroups.query({}),
  ])
  return persistRepeat(entries, settings, tabs, groups)
}

// Upgrade a running 0.2.8 session from the review page before its first reload.
// Only copy approvals that were already made in this browser session.
export async function rememberExisting() {
  const entries = await readEntries()
  const count = await remember(entries)
  const current = await readEntries()
  if (JSON.stringify(current) !== JSON.stringify(entries)) {
    await remember(current)
    throw new Error('Review changed')
  }
  return count
}

// An in-group reorder changes the recovery signature, not sleep eligibility.
export async function refreshRecovery() {
  const entries = await readEntries()
  if (Object.keys(entries).length) await remember(entries)
}

// Consume the stored snapshot once, before processing queued tab events. A
// cold worker in an ongoing Chrome session must not resurrect approvals.
export async function restoreRepeat(canceled: () => boolean, browserStartup: () => boolean) {
  if ((await chrome.storage.session.get(repeatKey))[repeatKey] !== undefined) return false
  const saved = await savedRecovery()
  if (!saved) return false
  const settings = await preferences.getValue()
  let entries: Entries = {}
  // Restored windows can arrive separately. Allow a bounded startup interval
  // for slower sessions. Never carry unresolved permissions into later browsing.
  for (const wait of [0, 300, 900, 1500, 2500, 4000, 5000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    if (canceled()) return false
    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({ windowType: 'normal' }),
      chrome.tabGroups.query({}),
    ])
    entries = await matchRecovery(saved, settings, tabs, groups, browserStartup())
    if (!browserStartup() && wait >= 900) break
    if (Object.keys(entries).length === saved.groups.reduce((n, g) => n + g.approved.length, 0))
      break
  }
  if (canceled()) return false
  await save(entries)
  return true
}

export async function previewRepeat() {
  // A just-reloaded worker may still be matching restored windows.
  await chrome.runtime.sendMessage({ action: 'repeatReady' }).catch(() => {})
  const { entries, candidates, groups, tabs } = await snapshot()
  const saved = await savedRecovery()
  const valid = repeatGroups(tabs, groups, entries)
  const enrolled = Object.keys(entries).length
  const active = new Set<number>()
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const byGroup = new Map(groups.map((group) => [group.id, group]))
  let pausedGroup: number | undefined
  for (const [key, entry] of Object.entries(entries)) {
    const id = Number(key)
    const tab = byId.get(id)
    const group = byGroup.get(entry.group)
    if (!tab || !group || !sameTab(tab, entry) || !sameGroup(group, entry)) continue
    if (valid.has(entry.group)) active.add(id)
    else pausedGroup = entry.group
  }
  const paused = enrolled - active.size
  const alone = paused === 1 && tabs.filter((tab) => tab.groupId === pausedGroup).length === 1
  // Ambiguous groups can match exact Chrome IDs on extension reload, but
  // cannot be identified safely when a browser restart assigns new IDs.
  const remembered = saved?.groups.reduce((count, record) => {
    if (record.ambiguous) return count
    return (
      count +
      record.approved.filter((index) => {
        const id = record.members[index]
        return id !== undefined && active.has(id) && entries[id]?.group === record.group
      }).length
    )
  }, 0)
  return { enrolled, paused, alone, candidates, remembered }
}

async function send(message: RepeatRequest) {
  const count = await chrome.runtime.sendMessage<RepeatRequest, number | null>(message)
  if (typeof count !== 'number') throw new Error('Review changed')
  return count
}

export async function enableRepeat(candidates: chrome.tabs.Tab[], minutes: number) {
  return send({
    action: 'enableRepeat',
    minutes,
    targets: candidates.map((t) => ({
      id: t.id!,
      window: t.windowId,
      group: t.groupId,
      host: matchKey(t.url, 'site')!,
    })),
  })
}

export async function stopRepeat() {
  await send({ action: 'stopRepeat' })
}

export async function shortenNames(targets: LabelTarget[]) {
  return send({ action: 'shortenNames', targets })
}

// A label change never grants group ownership or starts a timer. Refresh
// existing repeat approvals only for the exact groups in the user's preview.
async function applyNames(targets: LabelTarget[], canceled: (id: number) => boolean) {
  const entries = await readEntries()
  let changed = 0
  for (const target of targets) {
    const [group, tabs, windowGroups] = await Promise.all([
      chrome.tabGroups.get(target.id).catch(() => undefined),
      chrome.tabs.query({ groupId: target.id, windowType: 'normal' }),
      chrome.tabGroups.query({ windowId: target.window }),
    ])
    if (!group || canceled(target.id)) continue
    const current = labelTarget(group, tabs)
    if (
      !current ||
      current.window !== target.window ||
      current.host !== target.host ||
      current.original !== target.original ||
      current.color !== target.color ||
      availableTitle(
        current.title,
        windowGroups.filter((g) => g.id !== group.id).map((g) => g.title),
      ) !== target.title ||
      current.ids.length !== target.ids.length ||
      current.ids.some((id, i) => id !== target.ids[i])
    )
      continue
    const approved = Object.values(entries).filter((entry) => entry.group === group.id)
    if (approved.some((entry) => !sameGroup(group, entry))) continue

    const { title, host, color } = target
    const updated = await chrome.tabGroups.update(group.id, { title })
    if (updated?.title !== title || updated.color !== color || updated.shared) continue
    if (approved.length) {
      for (const item of approved) item.title = title
      await save(entries)
    } else {
      await chrome.storage.session.set({ [reviewLabelKey(group.id)]: { title, host, color } })
    }
    changed++
  }
  return changed
}

export async function changeRepeat(
  request: RepeatRequest,
  canceled: (groupId?: number) => boolean,
) {
  if (request.action === 'stopRepeat') {
    const entries: Entries = await readEntries().catch(() => ({}))
    await save({})
    // Let the user opt back in to a short label during this session. Keep
    // no tab IDs or permissions, and never let this prevent revocation.
    const labels = Object.values(entries).filter((e) => e.title && e.title !== e.host)
    if (labels.length)
      await chrome.storage.session
        .set(
          Object.fromEntries(
            labels.map(({ group, title, host, color }) => [
              reviewLabelKey(group),
              { title, host, color },
            ]),
          ),
        )
        .catch(() => {})
    return 0
  }
  if (request.action === 'shortenNames') return applyNames(request.targets, canceled)
  const { entries, candidates, groups, minutes } = await snapshot()
  if (
    !minutes ||
    minutes !== request.minutes ||
    !Array.isArray(request.targets) ||
    !request.targets.length
  )
    throw new Error('Invalid timer')
  for (const target of request.targets) {
    const group = groups.find((g) => g.id === target.group)
    const tab = candidates.find((t) => t.id === target.id)
    if (
      !tab ||
      !group ||
      matchKey(tab.url, 'site') !== target.host ||
      group.windowId !== target.window ||
      tab.groupId !== group.id ||
      tab.windowId !== target.window
    )
      throw new Error('Tabs changed')
    entries[target.id] = {
      window: target.window,
      group: target.group,
      host: target.host,
      title: group.title!,
      color: group.color,
    }
  }
  if (canceled()) throw new Error('Timer changed')
  return save(entries)
}

export async function checkRepeatGroup(group: chrome.tabGroups.TabGroup) {
  const entries = await readEntries()
  let changed = false
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.group === group.id && !sameGroup(group, entry)) {
      delete entries[Number(id)]
      changed = true
    }
  }
  if (changed) await save(entries)
}

export async function repeatMatches(
  tabs: chrome.tabs.Tab[],
  settings: Settings,
  interruptions?: {
    moved: Set<number>
    navigated: ReadonlyMap<number, string | undefined>
    replaced?: boolean
  },
) {
  const entries = await readEntries()
  const ids = new Set<number>()
  const groups = new Set<number>()
  if (!Object.keys(entries).length) return { ids, groups }
  const current = await chrome.tabGroups.query({})
  const valid = repeatGroups(tabs, current, entries)
  const byId = new Map(tabs.map((t) => [t.id, t]))
  let changed = false
  for (const [key, entry] of Object.entries(entries)) {
    const id = Number(key)
    const tab = byId.get(id)
    const group = current.find((g) => g.id === entry.group)
    if (
      !tab ||
      !group ||
      !sameTab(tab, entry) ||
      !sameGroup(group, entry) ||
      settings.mode !== 'site' ||
      interruptions?.moved.has(id) ||
      (interruptions?.navigated.has(id) && interruptions.navigated.get(id) !== entry.host)
    ) {
      delete entries[id]
      changed = true
    } else if (valid.has(entry.group)) {
      ids.add(id)
      groups.add(entry.group)
    }
  }
  if (changed) await save(entries)
  else if (interruptions?.replaced || interruptions?.navigated.size || interruptions?.moved.size)
    await persistRepeat(entries, settings, tabs, current)
  return { ids, groups }
}

// Re-check the approved member and the whole group just before the last
// tabs.get. The worker's event guards cover changes during that final lookup.
export async function stillRepeats(tab: chrome.tabs.Tab) {
  const [entries, group, members] = await Promise.all([
    readEntries(),
    chrome.tabGroups.get(tab.groupId),
    chrome.tabs.query({ groupId: tab.groupId }),
  ])
  const entry = entries[tab.id!]
  return (
    !!entry &&
    sameTab(tab, entry) &&
    sameGroup(group, entry) &&
    matchingGroupIds(members, [group], new Map([[group.id, entry.host]]), 'site').has(group.id)
  )
}

// Only Chrome's return value from our own discard can carry an approval to a
// new ID. A generic onReplaced (e.g. prerender) cannot grant permission.
export async function followDiscard(
  old: number,
  result: chrome.tabs.Tab,
  moved?: ReadonlySet<number>,
) {
  if (result.id === old) return
  const entries = await readEntries()
  const previous = entries[old]
  if (!previous) return
  delete entries[old]
  // A move may invalidate the old ID while Chrome is processing the discard.
  if (!moved?.has(old) && result.discarded && result.id !== undefined && sameTab(result, previous))
    entries[result.id] = previous
  await save(entries)
}
