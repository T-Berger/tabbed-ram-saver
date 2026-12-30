import { useEffect, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { RepeatPause } from './RepeatPause'
import { useGroupWarnings } from './useGroupWarnings'
import {
  allowOnce,
  exceptionKey,
  exceptionPrefix,
  readExceptions,
  revokeExceptions,
} from '@/platform/sleepExceptions'
import type { Settings } from '@/platform/storage'
import { repeatKey } from '@/platform/repeatSleep'
import { sleepBlocker, type IdleTimes } from '@/policy'
import { Button } from './ui/button'

interface Timers {
  idleSince?: IdleTimes
  idleGroups?: Record<number, number>
  repeatSleepTabs?: Record<number, { group: number }>
}

function useGroupTimers(tabs: chrome.tabs.Tab[], grouped: boolean) {
  const [snapshot, setSnapshot] = useState<{ timers: Timers; allowed: Set<number> }>()
  useEffect(() => {
    if (!grouped) {
      setSnapshot(undefined)
      return
    }
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      try {
        const [timers, allowed] = await Promise.all([
          chrome.storage.session.get<Timers>(['idleSince', 'idleGroups', repeatKey]),
          readExceptions(tabs),
        ])
        if (revision === current) setSnapshot({ timers, allowed })
      } catch {
        if (revision === current) setSnapshot(undefined)
      }
    }
    function onChange(changes: Record<string, chrome.storage.StorageChange>) {
      if (
        changes.idleSince ||
        changes.idleGroups ||
        changes[repeatKey] ||
        Object.keys(changes).some((key) => key.startsWith(exceptionPrefix))
      )
        void refresh()
    }
    chrome.storage.session.onChanged.addListener(onChange)
    void refresh()
    return () => {
      revision++
      chrome.storage.session.onChanged.removeListener(onChange)
    }
  }, [grouped, tabs])
  return grouped ? snapshot : undefined
}

export function SleepStatus({ tabs, settings }: { tabs: chrome.tabs.Tab[]; settings: Settings }) {
  const [error, setError] = useState(false)
  const [reviewError, setReviewError] = useState(false)
  const [saving, setSaving] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const warning = useGroupWarnings(tabs)
  const grouped = settings.groupSleepMinutes > 0
  const snapshot = useGroupTimers(tabs, grouped)
  const active = tabs.find((tab) => tab.active)
  const reasons = new Map<string, number>()
  let running = 0
  const blocked: chrome.tabs.Tab[] = []
  const allowed: number[] = []
  const repeating = new Set<number>()
  let paused = 0
  let pausedGroup: number | undefined
  for (const tab of tabs) {
    const { id, groupId } = tab
    const matched =
      id !== undefined && groupId >= 0 && snapshot?.timers.idleGroups?.[id] === groupId
    // The worker keeps approval when a group loses its match, but removes
    // the tab from idleGroups until the pair reforms.
    const enrolled =
      id !== undefined && groupId >= 0 && snapshot?.timers.repeatSleepTabs?.[id]?.group === groupId
    if (matched && enrolled) repeating.add(id)
    let reason: string | undefined = sleepBlocker(
      tab,
      settings.protectedHosts,
      matched ? (enrolled ? repeating : snapshot?.allowed) : undefined,
    )
    if (enrolled && !matched) {
      paused++
      pausedGroup = groupId
      if (!reason || reason === 'Auto-discard disabled') reason = 'Waiting for a matching group'
    }
    if (matched && !enrolled && active?.groupId === groupId) {
      if (snapshot?.allowed.has(id)) allowed.push(id)
      else if (reason === 'Auto-discard disabled') blocked.push(tab)
    }
    if (!reason && grouped) {
      if (groupId < 0) reason = 'Ungrouped'
      else if (!snapshot) reason = 'Checking group timers'
      else if (matched && snapshot.timers.idleSince?.[id] !== undefined) {
        running++
        reason = 'Grouped timer running'
      } else reason = 'No matching Tabbed group timer'
    }
    const label = reason ?? 'Ready for manual sleep'
    reasons.set(label, 1 + (reasons.get(label) ?? 0))
  }

  async function changeException() {
    if (!active || saving) return
    setSaving(true)
    setError(false)
    try {
      if (allowed.length) {
        await revokeExceptions(allowed.map(exceptionKey))
      } else {
        await allowOnce(active, blocked)
      }
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  async function reviewOpenGroups() {
    setReviewError(false)
    try {
      // A separate window keeps the current tab active in each existing window.
      await chrome.windows.create({
        url: chrome.runtime.getURL('existing-groups.html'),
        type: 'popup',
        width: 470,
        height: 760,
      })
      dialog.current?.close()
    } catch {
      setReviewError(true)
    }
  }

  let summary = 'No grouped timers running'
  if (!grouped) summary = 'Active, pinned & audible tabs stay awake.'
  else if (running)
    summary = running + (running === 1 ? ' grouped timer running' : ' grouped timers running')
  else if (paused) summary = 'Repeat sleep paused'
  else if (reasons.has('Auto-discard disabled')) summary = 'Auto-discard is off for some tabs'

  return (
    <footer>
      {warning.count || warning.readError ? (
        <span className="warning-summary" role="status" aria-label="Automatic grouping warning">
          <TriangleAlert size={16} aria-hidden="true" />
          {warning.count ? 'Group details not saved' : 'Group warnings unavailable'}
        </span>
      ) : (
        summary
      )}
      <button
        className="details"
        onClick={() => {
          setError(false)
          dialog.current?.showModal()
        }}
      >
        Sleep details
      </button>
      <dialog ref={dialog} aria-labelledby="sleep-details">
        <h2 id="sleep-details">Sleep details</h2>
        {warning.readError && (
          <div className="group-warning">
            <p role="alert">Could not load group warnings.</p>
            <button type="button" className="details" onClick={warning.retry}>
              Retry
            </button>
          </div>
        )}
        {warning.count > 0 && (
          <div className="group-warning">
            <strong>
              Could not save group details for {warning.count}{' '}
              {warning.count === 1 ? 'tab' : 'tabs'}.
            </strong>
            <p>
              The grouped sleep timer skips {warning.count === 1 ? 'this tab' : 'these tabs'}. To
              retry, ungroup in Chrome and choose{' '}
              {settings.mode === 'site' ? 'Group by site' : 'Group by URL'}.
            </p>
            <button type="button" className="details" onClick={warning.dismiss}>
              Dismiss warning
            </button>
            {warning.error && <p role="alert">Could not dismiss this warning. Try again.</p>}
          </div>
        )}
        <p>Tabs in this window</p>
        <dl>
          {Array.from(reasons, ([label, count]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
        {paused > 0 && (
          <RepeatPause
            count={paused}
            alone={paused === 1 && tabs.filter((tab) => tab.groupId === pausedGroup).length === 1}
          />
        )}
        {!warning.count && reasons.has('No matching Tabbed group timer') && (
          <p>
            In older groups, only tabs approved for repeat sleep get a timer. Adding a tab doesn’t
            approve it.
          </p>
        )}
        {allowed.length ? (
          <p>
            One-time sleep allowed for {allowed.length} {allowed.length === 1 ? 'tab' : 'tabs'} in
            this group. Chrome settings are unchanged.
          </p>
        ) : blocked.length ? (
          <p>
            Chrome has auto-discard off. Allow the grouped timer to sleep {blocked.length}{' '}
            background {blocked.length === 1 ? 'tab' : 'tabs'} in this group once? Reloading can
            erase unsaved edits.
          </p>
        ) : (
          reasons.has('Auto-discard disabled') && (
            <p>
              Chrome reports auto-discard is off.{' '}
              {grouped
                ? 'Open a tab in a matching Tabbed group to allow one-time sleep for its background tabs.'
                : 'One-time exceptions are available only with grouped sleep enabled.'}
            </p>
          )
        )}
        {error && <p role="alert">Could not update this group. Reopen Tabbed and try again.</p>}
        {repeating.size > 0 && (
          <p>
            Repeat sleep is on for {repeating.size} {repeating.size === 1 ? 'tab' : 'tabs'} in this
            window.
          </p>
        )}
        <button type="button" className="protect" onClick={reviewOpenGroups}>
          Review open groups across windows
        </button>
        {reviewError && <p role="alert">Could not open the review window. Try again.</p>}
        <div className="actions">
          <Button variant="secondary" onClick={() => dialog.current?.close()}>
            Done
          </Button>
          {(allowed.length > 0 || blocked.length > 0) && (
            <Button disabled={saving} onClick={changeException}>
              {allowed.length ? 'Revoke exception' : 'Allow once'}
            </Button>
          )}
        </div>
      </dialog>
    </footer>
  )
}
