import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  enableRepeat,
  previewRepeat,
  stopRepeat,
  rememberExisting,
  shortenRepeat,
} from '@/platform/repeatSleep'
import { matchKey } from '@/policy'
import './repeat.css'

type Preview = Awaited<ReturnType<typeof previewRepeat>>

export function RepeatSleep({ minutes }: { minutes: number }) {
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let current = true
    previewRepeat().then(
      (result) => {
        if (current) setPreview(result)
      },
      () => {
        if (current) setError(true)
      },
    )
    return () => {
      current = false
    }
  }, [])

  const { enrolled = 0, candidates = [] } = preview ?? {}
  const count = candidates.length
  const groups = new Set(candidates.map((tab) => tab.groupId)).size
  async function change() {
    if (!preview || busy || (!enrolled && (!count || !minutes))) return
    setBusy(true)
    setError(false)
    try {
      if (enrolled) {
        await stopRepeat()
        setPreview(undefined)
        setPreview(await previewRepeat())
      } else {
        const total = await enableRepeat(candidates, minutes)
        if (!total) throw new Error('Tabs changed')
        setPreview(await previewRepeat())
      }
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
      if ((await rememberExisting()) !== enrolled) throw new Error('Review changed')
      setPreview(await previewRepeat())
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  async function shorten() {
    setBusy(true)
    setError(false)
    try {
      await shortenRepeat()
      setPreview(await previewRepeat())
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
          {enrolled > 0 ? (
            <p role="status" className="repeat-status">
              {`Repeat sleep enabled for ${enrolled} ${enrolled === 1 ? 'tab' : 'tabs'}`}
            </p>
          ) : count > 0 ? (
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
          )}
          {!!(enrolled || count) && (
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
          {enrolled > 0 &&
            (preview.remembered ? (
              <p className="repeat-status">Remembered for restarts</p>
            ) : (
              <div className="actions">
                <Button disabled={busy} onClick={remember}>
                  Remember after restart
                </Button>
              </div>
            ))}
          {preview.longNames > 0 && (
            <div className="actions">
              <Button variant="secondary" disabled={busy} onClick={shorten}>
                Shorten {preview.longNames} group {preview.longNames === 1 ? 'name' : 'names'}
              </Button>
            </div>
          )}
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
