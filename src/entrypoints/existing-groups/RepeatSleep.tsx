import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  enableRepeat,
  previewRepeat,
  stopRepeat,
  rememberExisting,
  repeatKey,
} from '@/platform/repeatSleep'
import { recoveryKey } from '@/platform/repeatRecovery'
import { matchKey } from '@/policy'
import './repeat.css'

type Preview = Awaited<ReturnType<typeof previewRepeat>>

export function RepeatSleep({ minutes }: { minutes: number }) {
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const { enrolled = 0, paused = 0, candidates = [] } = preview ?? {}
  const enabled = enrolled - paused
  useEffect(() => {
    if (busy) return
    let revision = 0
    let last: Preview | undefined
    function refresh() {
      const current = ++revision
      previewRepeat().then(
        (result) => {
          if (current !== revision) return
          last = result
          setPreview(result)
        },
        () => {
          if (current === revision) setError(true)
        },
      )
    }
    // Keep an open review in sync when a pair breaks or reforms. Never
    // silently expand the list of candidates awaiting the user's approval.
    function changed(changes: Record<string, chrome.storage.StorageChange>) {
      if (last?.enrolled === 0 && !Object.keys(changes[repeatKey]?.newValue ?? {}).length) return
      if (changes[recoveryKey] || changes[repeatKey]) refresh()
    }
    // Session-only approvals have no recovery record to notify us when
    // their last matching sibling leaves.
    function checkSessionOnly() {
      if (last?.enrolled && last.remembered === undefined) refresh()
    }
    function updated(_id: number, change: chrome.tabs.OnUpdatedInfo) {
      if (change.groupId !== undefined || change.url !== undefined) checkSessionOnly()
    }
    chrome.storage.onChanged.addListener(changed)
    chrome.tabs.onRemoved.addListener(checkSessionOnly)
    chrome.tabs.onUpdated.addListener(updated)
    refresh()
    return () => {
      revision++
      chrome.storage.onChanged.removeListener(changed)
      chrome.tabs.onRemoved.removeListener(checkSessionOnly)
      chrome.tabs.onUpdated.removeListener(updated)
    }
  }, [busy])
  const count = candidates.length
  const groups = new Set(candidates.map((tab) => tab.groupId)).size
  async function change() {
    if (!preview || busy || (!enrolled && (!count || !minutes))) return
    setBusy(true)
    setError(false)
    try {
      if (enrolled) {
        await stopRepeat()
      } else {
        const total = await enableRepeat(candidates, minutes)
        if (!total) throw new Error('Tabs changed')
      }
      setPreview(undefined)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  async function remember() {
    setBusy(true)
    setError(false)
    try {
      await rememberExisting()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="repeat-sleep" role="region" aria-labelledby="repeat-heading">
      <h2 id="repeat-heading">Repeat sleep</h2>
      {error && <p role="alert">Could not update repeat sleep. Refresh and try again.</p>}
      {!preview ? (
        !error && <p role="status">Checking sleeping tabs…</p>
      ) : (
        <>
          {enabled > 0 && (
            <p role="status" className="repeat-status">
              {`Repeat sleep enabled for ${enabled} ${enabled === 1 ? 'tab' : 'tabs'}`}
            </p>
          )}
          {paused > 0 && (
            <>
              <p role="status" className="repeat-status">
                {`Repeat sleep paused for ${paused} ${paused === 1 ? 'tab' : 'tabs'}`}
              </p>
              <p>
                {preview.alone
                  ? 'Add a second tab from the same website to this group to resume repeat sleep. Until then, the approval won’t survive a restart.'
                  : 'Repeat sleep resumes when each group has at least two tabs, all from the same website. Paused approvals won’t survive a restart.'}
              </p>
            </>
          )}
          {!enrolled &&
            (count > 0 ? (
              <>
                <p>
                  {`${count} sleeping ${count === 1 ? 'tab' : 'tabs'} in ${groups} ${groups === 1 ? 'website group' : 'website groups'}.`}
                </p>
                <details>
                  <summary>Review sleeping tabs</summary>
                  <ul>
                    {candidates.map((tab) => (
                      <li key={tab.id}>
                        <bdi>{matchKey(tab.url, 'site')}</bdi>
                        <span>{'Tab ID ' + tab.id}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            ) : (
              <p>No eligible sleeping tabs in matching website groups.</p>
            ))}
          {!!(enabled || (!enrolled && count)) && (
            <>
              <p>
                After you wake a tab and switch away, it sleeps again after {minutes}{' '}
                {minutes === 1 ? 'minute' : 'minutes'}. Tabbed uses local page fingerprints to
                recognize restored groups after a browser restart or extension reload. Changing the
                timer, site or group ends approval.
              </p>
              <p className="review-warning">
                Save edits before switching away. These tabs can sleep even with Chrome auto-discard
                off. Reloading can lose unsaved work.
              </p>
            </>
          )}
          {enabled > 0 &&
            (preview.remembered === enrolled ? (
              <p className="repeat-status">Remembered for restarts</p>
            ) : preview.remembered !== undefined ? (
              <>
                <p className="repeat-status">
                  {preview.remembered} of {enrolled} {enrolled === 1 ? 'tab' : 'tabs'} remembered
                  for restarts
                </p>
                {preview.remembered < enabled && (
                  <p>
                    Chrome may not restore the other approvals if a group changed or has identical
                    pages.
                  </p>
                )}
              </>
            ) : (
              <div className="actions">
                <Button disabled={busy} onClick={remember}>
                  Remember after restart
                </Button>
              </div>
            ))}
          <div className="actions">
            {enrolled > 0 ? (
              <Button variant="secondary" disabled={busy} onClick={change}>
                Stop repeat sleep
              </Button>
            ) : (
              <Button disabled={busy || !count || !minutes} onClick={change}>
                Enable repeat sleep
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
