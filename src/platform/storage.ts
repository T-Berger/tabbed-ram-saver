import { storage } from '@wxt-dev/storage'
import type { MatchMode } from '../policy'

export const delays = [5, 15, 30, 60, 120, 240]

export const groupDelays = [1, ...delays]

export interface Settings {
  autoSleep: boolean
  minutes: number
  autoGroup: boolean
  groupSleepMinutes: number
  mode: MatchMode
  protectedHosts: string[]
}

// Versions 0.1.0 and 0.1.1 stored the same boolean for the old default
// and an explicit choice. Never infer consent from that boolean alone.
type StoredSettings = Omit<Settings, 'groupSleepMinutes'> & {
  autoSleepConfirmed?: boolean
  groupSleepMinutes?: number
  groupSleepConfirmed?: boolean
}

const stored = storage.defineItem<StoredSettings>('local:preferences', {
  fallback: {
    autoSleep: false,
    minutes: 30,
    autoGroup: false,
    mode: 'site',
    protectedHosts: [],
  },
  version: 2,
  migrations: {
    2: (old: StoredSettings) => ({ ...old, autoSleep: false }),
  },
})

// Also guard raw change events and reads if storage migration fails.
function effective(value: StoredSettings): Settings {
  const delay = value.groupSleepMinutes ?? 0
  const grouped =
    value.autoGroup === true && value.groupSleepConfirmed === true && groupDelays.includes(delay)
  return {
    ...value,
    groupSleepMinutes: grouped ? delay : 0,
    autoSleep: !grouped && value.autoSleep === true && value.autoSleepConfirmed === true,
  }
}

export const preferences = {
  async getValue() {
    return effective(await stored.getValue())
  },
  setValue(value: Settings) {
    return stored.setValue({
      ...value,
      autoSleepConfirmed: value.autoSleep,
      groupSleepConfirmed: value.groupSleepMinutes > 0,
    })
  },
  watch(listener: (next: Settings, previous: Settings) => void) {
    return stored.watch((next, previous) => listener(effective(next), effective(previous)))
  },
}
