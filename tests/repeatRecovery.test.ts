import { afterEach, expect, it, vi } from 'vitest'
import { matchRecovery, persistRepeat, savedRecovery } from '../src/platform/repeatRecovery'

const settings = {
  autoGroup: true,
  groupSleepMinutes: 1,
  mode: 'site' as const,
  minutes: 30,
  autoSleep: false,
  protectedHosts: [],
}
function example(base: number, duplicate = false) {
  const group: chrome.tabGroups.TabGroup = {
    windowId: base + 1,
    id: base + 2,
    title: 'sample.test',
    color: 'pink',
    shared: false,
    collapsed: false,
  }
  const tabs = [0, 1].map(
    (index) =>
      ({
        id: base + 3 + index,
        windowId: group.windowId,
        groupId: group.id,
        index,
        url: 'https://sample.test/private?item=' + (duplicate ? 0 : index),
        autoDiscardable: false,
        incognito: false,
      }) as chrome.tabs.Tab,
  )
  return { tabs, group }
}
async function remember(duplicate = false, flag = false) {
  const { tabs, group } = example(0, duplicate)
  const local: Record<string, unknown> = {}
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: async () => local, set: async (obj: object) => Object.assign(local, obj) },
    },
  })
  tabs[0]!.autoDiscardable = flag
  await persistRepeat(
    {
      3: {
        group: group.id,
        window: 1,
        host: group.title!,
        color: group.color,
        autoDiscardable: flag,
      },
    },
    settings,
    tabs,
    [group],
  )
  const stored = await savedRecovery()
  expect(JSON.stringify(stored)).not.toContain('sample.test')
  expect(JSON.stringify(stored)).not.toContain('private')
  return stored!
}
afterEach(() => vi.unstubAllGlobals())

it('matches only the reviewed member after a full ID turnover, including when Chrome resets the flag', async () => {
  const saved = await remember()
  const { tabs, group } = example(100)
  tabs[0]!.autoDiscardable = true
  expect(Object.keys(await matchRecovery(saved, settings, tabs, [group]))).toEqual(['103'])
  expect(await matchRecovery(saved, { ...settings, groupSleepMinutes: 5 }, tabs, [group])).toEqual(
    {},
  )
  expect(await matchRecovery(saved, settings, tabs, [{ ...group, shared: true }])).toEqual({})
  tabs[1]!.url += 'changed'
  expect(await matchRecovery(saved, settings, tabs, [group])).toEqual({})
})
it('refuses partial ID replacements, ambiguous duplicates and newly applied blocks', async () => {
  const original = example(0)
  const saved = await remember()
  original.tabs[0]!.id = 100
  expect(await matchRecovery(saved, settings, original.tabs, [original.group])).toEqual({})
  const next = example(10, true)
  expect(await matchRecovery(await remember(true), settings, next.tabs, [next.group])).toEqual({})
  const fresh = example(100)
  expect(
    await matchRecovery(await remember(false, true), settings, fresh.tabs, [fresh.group]),
  ).toEqual({})
  const other = example(200)
  expect(
    await matchRecovery(
      saved,
      settings,
      [...fresh.tabs, ...other.tabs],
      [fresh.group, other.group],
    ),
  ).toEqual({})
})
