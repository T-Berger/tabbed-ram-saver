import { matchingGroupIds } from '../groups'
import { matchKey } from '../policy'
import type { Settings } from './storage'

export const recoveryKey = 'repeatRecovery'
export type RepeatEntry = {
  group: number
  window: number
  host: string
  title?: string
  color: chrome.tabGroups.TabGroup['color']
  // Old session-only approvals were always for tabs with auto-discard off.
  autoDiscardable?: boolean
}
export type Entries = Record<number, RepeatEntry>

interface SavedGroup {
  signature: string
  window: number
  group: number
  members: number[]
  approved: number[]
  blocked: number[]
  ambiguous: boolean
}
interface Recovery {
  salt: string
  minutes: number
  groups: SavedGroup[]
}

// Group IDs are session-specific. Match the complete ordered set of pages,
// title and color, never just a domain. Only salted digests go to local storage.
async function describe(
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  salt: string,
) {
  // The exact title is part of the signed-off snapshot below. Check all
  // members against their real host, never infer a host from the short title.
  const hosts = new Map<number, string>()
  for (const tab of tabs) {
    const host = matchKey(tab.url, 'site')
    if (host && tab.groupId >= 0) hosts.set(tab.groupId, host)
  }
  const valid = matchingGroupIds(tabs, groups, hosts, 'site')
  return Promise.all(
    groups
      .filter((g) => valid.has(g.id))
      .map(async (group) => {
        const members = tabs.filter((t) => t.groupId === group.id).sort((a, b) => a.index - b.index)
        const bytes = new TextEncoder().encode(
          JSON.stringify([salt, group.title, group.color, members.map((t) => t.url)]),
        )
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        return { group, members, signature: btoa(String.fromCharCode(...new Uint8Array(digest))) }
      }),
  )
}

export async function savedRecovery() {
  const saved = await chrome.storage.local.get<{ repeatRecovery?: Recovery }>(recoveryKey)
  return saved.repeatRecovery
}

export async function persistRepeat(
  entries: Entries,
  settings: Settings,
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
) {
  if (!Object.keys(entries).length || settings.mode !== 'site' || !settings.groupSleepMinutes) {
    await chrome.storage.local.remove(recoveryKey)
    return 0
  }
  const previous = await savedRecovery()
  const salt = previous?.salt ?? crypto.randomUUID()
  const shapes = await describe(tabs, groups, salt)
  const records: SavedGroup[] = []
  let count = 0
  for (const { group, members, signature } of shapes) {
    const approved: number[] = []
    members.forEach((tab, index) => {
      const entry = entries[tab.id!]
      if (
        entry &&
        entry.group === group.id &&
        entry.window === group.windowId &&
        entry.host === matchKey(tab.url, 'site') &&
        (entry.title ?? entry.host) === group.title &&
        entry.color === group.color &&
        (entry.autoDiscardable ?? false) === tab.autoDiscardable
      )
        approved.push(index)
    })
    if (!approved.length) continue
    count += approved.length
    const ambiguous =
      shapes.some((other) => other.signature === signature && group.id !== other.group.id) ||
      approved.some((i) =>
        members.some((tab, j) => tab.url === members[i]!.url && !approved.includes(j)),
      )
    records.push({
      signature,
      group: group.id,
      window: group.windowId,
      members: members.map((t) => t.id!),
      approved,
      blocked: approved.filter((i) => members[i]!.autoDiscardable === false),
      ambiguous,
    })
  }
  const value: Recovery = { salt, minutes: settings.groupSleepMinutes, groups: records }
  if (!records.length) await chrome.storage.local.remove(recoveryKey)
  else if (JSON.stringify(value) !== JSON.stringify(previous))
    await chrome.storage.local.set({ [recoveryKey]: value })
  return count
}

export async function matchRecovery(
  saved: Recovery,
  settings: Settings,
  tabs: chrome.tabs.Tab[],
  groups: chrome.tabGroups.TabGroup[],
  browserStartup: boolean,
) {
  const entries: Entries = {}
  if (
    !settings.groupSleepMinutes ||
    settings.mode !== 'site' ||
    saved.minutes !== settings.groupSleepMinutes
  )
    return entries
  const shapes = await describe(tabs, groups, saved.salt)
  for (const record of saved.groups) {
    const possible = shapes.filter((shape) => shape.signature === record.signature)
    // An extension reload preserves IDs. A browser restart generally replaces
    // all of them. Never guess which identical group or duplicate was approved.
    const exact = possible.find(
      ({ group, members }) =>
        group.id === record.group &&
        group.windowId === record.window &&
        members.every((tab, i) => tab.id === record.members[i]),
    )
    // Closing a whole window can remove every original ID in a live session.
    // Only a browser startup permits recovery by signature alone.
    if (!exact && !browserStartup) continue
    const sameSession =
      groups.some((g) => g.id === record.group) ||
      tabs.some(
        (t) =>
          t.windowId === record.window || (t.id !== undefined && record.members.includes(t.id)),
      )
    const match =
      exact ??
      (!sameSession && !record.ambiguous && possible.length === 1 ? possible[0] : undefined)
    if (!match) continue
    const { group, members } = match
    for (const index of record.approved) {
      const tab = members[index]
      if (!tab || tab.id === undefined) continue
      if (tab.autoDiscardable === false && !record.blocked.includes(index)) continue
      entries[tab.id] = {
        group: group.id,
        window: group.windowId,
        host: matchKey(tab.url, 'site')!,
        title: group.title!,
        color: group.color,
        autoDiscardable: tab.autoDiscardable,
      }
    }
  }
  return entries
}
