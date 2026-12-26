import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('retries warning restoration without losing failures seen by the current worker', async () => {
  const { groupWarnings, flagGroup } = await import('../src/platform/groupWarnings')
  const getKeys = vi
    .fn()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue(['automaticGroupWarning-14', 'sleep-once-15'])
  vi.stubGlobal('chrome', {
    storage: { session: { getKeys, set: vi.fn().mockRejectedValue(new Error('Storage full')) } },
    runtime: { sendMessage: vi.fn().mockResolvedValue(undefined) },
  })
  expect(await groupWarnings()).toBeNull()
  await flagGroup(16)
  expect(await groupWarnings()).toEqual([16, 14])
  expect(await groupWarnings()).toEqual([16, 14])
  expect(getKeys).toHaveBeenCalledTimes(2)
})
