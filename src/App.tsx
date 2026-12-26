import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Layers,
  Moon,
  ShieldCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { KeepAwake } from '@/components/KeepAwake'
import { SleepPrompt } from '@/components/SleepPrompt'
import { SleepStatus } from '@/components/SleepStatus'
import { SleepingTabs } from '@/components/SleepingTabs'
import { preferences, delays, groupDelays, type Settings } from '@/platform/storage'
import { type Request, runAction } from '@/platform/actions'
import { canSleep, matchKey } from '@/policy'
import mark from '@/assets/mark.svg'

function countTabs(n: number) {
  return n + (n === 1 ? ' tab' : ' tabs')
}
function duration(n: number) {
  return n === 1 ? '1 minute' : n < 60 ? n + ' minutes' : n === 60 ? '1 hour' : n / 60 + ' hours'
}

function Toggle({ label, active, toggle }: { label: string; active: boolean; toggle: () => void }) {
  return (
    <button
      className="switch"
      type="button"
      aria-label={label}
      role="switch"
      aria-checked={active}
      onClick={toggle}
    >
      <span />
    </button>
  )
}

export function App() {
  const [settings, setSettings] = useState<Settings>()
  const [tabs, setTabs] = useState<chrome.tabs.Tab[]>([])
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<'all' | number>()
  const keepAwake = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      keepAwake.current?.focus()
    }
  }, [editing])

  useEffect(() => {
    let timer: number
    let revision = 0
    const refresh = () => {
      const request = ++revision
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        chrome.tabs
          .query({ currentWindow: true, windowType: 'normal' })
          .then((current) => {
            if (request === revision) setTabs(current)
          })
          .catch(() => {
            if (request === revision) setError('Could not read the tabs in this window.')
          })
      }, 50)
    }
    refresh()
    chrome.tabs.onUpdated.addListener(refresh)
    chrome.tabs.onCreated.addListener(refresh)
    chrome.tabs.onRemoved.addListener(refresh)
    chrome.tabs.onActivated.addListener(refresh)
    chrome.tabs.onAttached.addListener(refresh)
    chrome.tabs.onDetached.addListener(refresh)
    chrome.tabs.onReplaced.addListener(refresh)
    chrome.tabs.onMoved.addListener(refresh)
    preferences
      .getValue()
      .then(setSettings)
      .catch(() => setError('Could not load preferences. Reopen Tabbed to try again.'))
    const unwatch = preferences.watch(setSettings)
    return () => {
      revision++
      clearTimeout(timer)
      unwatch()
      chrome.tabs.onUpdated.removeListener(refresh)
      chrome.tabs.onCreated.removeListener(refresh)
      chrome.tabs.onRemoved.removeListener(refresh)
      chrome.tabs.onActivated.removeListener(refresh)
      chrome.tabs.onAttached.removeListener(refresh)
      chrome.tabs.onDetached.removeListener(refresh)
      chrome.tabs.onReplaced.removeListener(refresh)
      chrome.tabs.onMoved.removeListener(refresh)
    }
  }, [])

  if (!settings)
    return (
      <main className="p-5" role="status">
        {error || 'Checking tabs…'}
      </main>
    )
  const { autoSleep, autoGroup, mode, minutes, protectedHosts, groupSleepMinutes } = settings
  const title = chrome.runtime.getManifest().name
  const [name, descriptor] = title.split(' – ')
  const sleeping = tabs.filter((t) => t.discarded && !t.incognito)
  const eligible = tabs.filter((t) => canSleep(t, protectedHosts)).length
  const host = matchKey(tabs.find((t) => t.active && !t.incognito)?.url, 'site')
  const windowId = tabs[0]?.windowId

  async function save(change: Partial<Settings>) {
    if (!settings) return false
    setNotice(
      change.groupSleepMinutes
        ? 'Auto-group is on. Only matching groups will sleep.'
        : change.autoGroup
          ? 'New matches will group as pages load.'
          : change.mode
            ? 'Applies to manual and automatic grouping.'
            : '',
    )
    setError('')
    const next = { ...settings, ...change }
    setSettings(next)
    try {
      await preferences.setValue(next)
      return true
    } catch {
      setSettings(settings)
      setNotice('')
      setError('Could not save your changes. Please try again.')
      return false
    }
  }

  function editSites() {
    setConfirming(undefined)
    setEditing(true)
    setNotice('')
    setError('')
  }

  async function act(action: Request['action']) {
    if (windowId === undefined) return
    setError('')
    setBusy(true)
    setNotice(action === 'sleep' ? 'Putting tabs to sleep…' : 'Grouping matches…')
    try {
      const { changed, failed, detailsFailed } = await runAction({ action, windowId })
      const message =
        action === 'sleep'
          ? changed
            ? countTabs(changed) + ' put to sleep.'
            : 'No tabs ready for sleep.'
          : changed
            ? countTabs(changed) + ' grouped.'
            : 'No new matches in this window.'
      const details = detailsFailed
        ? ' Could not save group details for ' + countTabs(detailsFailed) + '.'
        : ''
      setNotice(message + details + (failed ? ' Skipped ' + countTabs(failed) + '.' : ''))
      // A failure refreshing the count cannot undo a completed Chrome action.
      try {
        setTabs(await chrome.tabs.query({ windowId, windowType: 'normal' }))
      } catch {
        setError('Could not refresh tab counts. Reopen Tabbed to refresh them.')
      }
    } catch {
      setError('Chrome could not finish that action. Try again.')
      setNotice('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header>
        <h1 aria-label={title}>
          <img src={mark} width="22" height="22" alt="" />
          {name} <span>{descriptor}</span>
        </h1>
        <SleepingTabs tabs={sleeping} total={countTabs(tabs.length)} />
      </header>
      <section>
        {error && <p role="alert">{error}</p>}
        {editing ? (
          <KeepAwake
            hosts={protectedHosts}
            current={host}
            onSave={(list) => save({ protectedHosts: list })}
            back={() => {
              restoreFocus.current = true
              setError('')
              setEditing(false)
            }}
          />
        ) : (
          <>
            <div className="actions quick">
              <Button
                onClick={() => act('sleep')}
                disabled={busy || !eligible}
                aria-describedby="save-edits"
                title="Put eligible background tabs in this window to sleep"
              >
                <Moon size={18} aria-hidden="true" />
                {eligible ? 'Sleep ' + countTabs(eligible) : 'Sleep now'}
              </Button>
              <Button
                variant="secondary"
                onClick={() => act('group')}
                disabled={busy || tabs.length < 2}
                title={
                  mode === 'site'
                    ? 'Group tabs with the same host'
                    : 'Group tabs with the same exact URL'
                }
              >
                <Layers size={18} aria-hidden="true" />
                {mode === 'site' ? 'Group by site' : 'Group by URL'}
              </Button>
            </div>
            <p id="save-edits">
              {tabs.length < 2
                ? 'Open more tabs to sleep or group them.'
                : 'Save edits first. Sleeping tabs reload on return.'}
            </p>
            <p className="notice" role="status">
              {notice}
            </p>
            <div className="rules">
              <div className="rule">
                <Layers className="rule-icon" size={23} aria-hidden="true" />
                <div className="rule-text">
                  <h2>Auto-group</h2>
                  <div className="choice">
                    <select
                      aria-label="Group tabs by"
                      aria-describedby="applies-to"
                      value={mode}
                      onChange={(event) =>
                        save({ mode: event.target.value === 'site' ? 'site' : 'page' })
                      }
                    >
                      <option value="site">By website</option>
                      <option value="page">By exact URL</option>
                    </select>
                    <ChevronDown size={15} />
                  </div>
                  <span className="sr-only" id="applies-to">
                    Applies to manual and automatic grouping.
                  </span>
                </div>
                <Toggle
                  label="Auto-group"
                  active={autoGroup}
                  toggle={() => save({ autoGroup: !autoGroup, groupSleepMinutes: 0 })}
                />
              </div>
              <div className="then-sleep">
                <CornerDownRight size={17} aria-hidden="true" />
                <label htmlFor="group-delay">Then sleep grouped tabs</label>
                <div className="choice">
                  <select
                    id="group-delay"
                    value={groupSleepMinutes}
                    onChange={(event) => {
                      const delay = Number(event.target.value)
                      if (delay === 0) void save({ groupSleepMinutes: 0 })
                      else setConfirming(delay)
                    }}
                  >
                    <option value="0">Off</option>
                    {groupDelays.map((n) => (
                      <option key={n} value={n}>
                        After {duration(n)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} />
                </div>
              </div>
              <div className="rule">
                <Clock className="rule-icon" size={23} aria-hidden="true" />
                <div className="rule-text">
                  <h2>Auto-sleep all sites</h2>
                  <div className="choice">
                    <select
                      aria-label="Idle time"
                      value={minutes}
                      onChange={(event) => save({ minutes: Number(event.target.value) })}
                    >
                      {delays.map((n) => (
                        <option key={n} value={n}>
                          After {duration(n)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={15} />
                  </div>
                </div>
                <Toggle
                  label="Auto-sleep all sites"
                  active={autoSleep}
                  toggle={() =>
                    autoSleep ? void save({ autoSleep: false }) : setConfirming('all')
                  }
                />
              </div>
              <button type="button" ref={keepAwake} className="rule" onClick={editSites}>
                <ShieldCheck className="rule-icon" size={23} aria-hidden="true" />
                <span className="rule-text">
                  <strong>Keep awake</strong>
                  <span>
                    {protectedHosts.length
                      ? protectedHosts.length +
                        (protectedHosts.length === 1 ? ' protected site' : ' protected sites')
                      : 'Add sites to skip'}
                  </span>
                </span>
                <ChevronRight className="arrow" size={20} />
              </button>
            </div>
            <SleepStatus settings={settings} tabs={tabs} />
            {confirming && (
              <SleepPrompt
                delay={duration(confirming === 'all' ? minutes : confirming)}
                grouped={confirming !== 'all'}
                replaces={confirming === 'all' ? !!groupSleepMinutes : autoSleep}
                match={mode === 'site' ? 'site' : 'exact URL'}
                close={() => setConfirming(undefined)}
                protect={editSites}
                enable={() => {
                  setConfirming(undefined)
                  void save(
                    confirming === 'all'
                      ? { autoSleep: true, groupSleepMinutes: 0 }
                      : { autoGroup: true, groupSleepMinutes: confirming, autoSleep: false },
                  )
                }}
              />
            )}
          </>
        )}
      </section>
    </main>
  )
}
