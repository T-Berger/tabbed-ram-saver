import { shortenNames } from '@/platform/repeatSleep'
import { useEffect, useRef, useState } from 'react'
import { Hourglass, Layers, ShieldCheck } from 'lucide-react'
import mark from '@/assets/mark.svg'
import { Button } from '@/components/ui/button'
import { renderPage } from '@/lib/render'
import { reviewGroups, type Review } from './run'
import { RepeatSleep } from './RepeatSleep'
import './review.css'

type Result = Awaited<ReturnType<Review['run']>>

function ReviewGroups() {
  const [review, setReview] = useState<Review>()
  const [renaming, setRenaming] = useState(false)
  const [nameError, setNameError] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [cleanupError, setCleanupError] = useState(false)
  const [custom, setCustom] = useState(false)
  const [error, setError] = useState(false)
  const [stale, setStale] = useState<'settings' | 'timers'>()
  const [remaining, setRemaining] = useState<number>()
  const [result, setResult] = useState<Result | 'canceled'>()
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const cancel = () => current.abort()
    window.addEventListener('pagehide', cancel)
    reviewGroups(current.signal, (reason) => {
      if (current.signal.aborted) return
      cancel()
      setStale(reason)
    }).then(
      (value) => {
        if (!current.signal.aborted) setReview(value)
      },
      () => {
        if (!current.signal.aborted) setError(true)
        cancel()
      },
    )
    return () => {
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [])

  const scope = custom ? 'all' : 'site'
  const targets = review?.[scope] ?? []
  const blocked = targets.filter((t) => t.autoDiscardable === false).length
  const groupCount = new Set(targets.map((t) => t.groupId)).size
  const regularTimers = review?.alreadyTimed ? (
    <p>
      {review.alreadyTimed === 1
        ? '1 tab already has a separate timer and may sleep sooner.'
        : review.alreadyTimed + ' tabs already have separate timers and may sleep sooner.'}
    </p>
  ) : null
  const refresh = (
    <Button variant="secondary" onClick={() => window.location.reload()}>
      Refresh
    </Button>
  )
  async function clean(target: Review['cleanup'][number]) {
    if (
      !review ||
      cleaning ||
      renaming ||
      remaining !== undefined ||
      controller.current?.signal.aborted
    )
      return
    setCleaning(true)
    try {
      await review.applyCleanup(target)
      window.location.reload()
    } catch {
      setCleanupError(true)
      setCleaning(false)
    }
  }
  async function shorten() {
    if (
      !review?.labels.length ||
      renaming ||
      remaining !== undefined ||
      controller.current?.signal.aborted
    )
      return
    setRenaming(true)
    try {
      const changed = await shortenNames(review.labels)
      // The old one-time review must never keep using its pre-rename snapshot.
      if (changed !== review.labels.length) throw new Error('Review changed')
      window.location.reload()
    } catch {
      setNameError(true)
      setRenaming(false)
    }
  }
  function start() {
    const current = controller.current
    if (
      !review?.minutes ||
      !current ||
      current.signal.aborted ||
      !targets.length ||
      remaining !== undefined
    )
      return
    const deadline = Date.now() + review.minutes * 60_000
    const tick = () => {
      if (current.signal.aborted) return
      const left = Math.max(0, deadline - Date.now())
      setRemaining(Math.ceil(left / 1000))
      if (left > 0) {
        window.setTimeout(tick, Math.min(1000, left))
        return
      }
      review
        .run(scope, deadline)
        .then(
          (value) => {
            if (!current.signal.aborted) setResult(value)
          },
          () => setError(true),
        )
        .finally(() => current.abort())
    }
    tick()
  }
  function cancel() {
    controller.current?.abort()
    setResult('canceled')
  }
  return (
    <main className="review">
      <header>
        <h1>
          <img src={mark} width="22" height="22" alt="" />
          Tabbed <span>RAM Saver</span>
        </h1>
        <div className="review-title">
          <Layers size={21} aria-hidden="true" />
          Open groups
        </div>
        <div className="total">Names and sleep timers across Chrome windows</div>
      </header>
      <section>
        {review &&
          !stale &&
          !error &&
          !result &&
          !renaming &&
          !nameError &&
          remaining === undefined &&
          review.cleanup.length > 0 && (
            <div className="repeat-sleep">
              <details>
                <summary>Review group cleanup ({review.cleanup.length})</summary>
                <p>
                  Choose which website groups to combine or ungroup. Tabs stay open in the same
                  window. Merging keeps the first group and removes grouped sleep timers from tabs
                  moved into it.
                </p>
                <ul className="cleanup-list">
                  {review.cleanup.map((target) => (
                    <li key={target.groups[0]!.id}>
                      <div>
                        <strong>
                          <bdi>{target.host}</bdi>
                        </strong>
                        <div>
                          Window {review.windows.indexOf(target.windowId) + 1} · Tab{' '}
                          {target.groups[0]!.position}
                        </div>
                        <div>
                          {target.groups
                            .map((g) => g.title + ' (' + g.ids.length + ')')
                            .join(' + ')}
                        </div>
                      </div>
                      <Button
                        variant="secondary"
                        disabled={cleaning || cleanupError}
                        onClick={() => clean(target)}
                      >
                        {target.release
                          ? 'Ungroup 1 tab'
                          : 'Merge ' + target.groups.length + ' groups'}
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}
        {review &&
          !cleaning &&
          !cleanupError &&
          !stale &&
          !error &&
          !result &&
          remaining === undefined &&
          review.labels.length > 0 && (
            <div className="repeat-sleep">
              <h2>Short group names</h2>
              <p>
                Remove website endings and old Tabbed icons without changing sleep permissions.
                Mixed and shared groups stay untouched.
              </p>
              <details>
                <summary>Preview names</summary>
                <ul>
                  {review.labels.map(({ id, original, title }) => (
                    <li key={id}>
                      <bdi>{original}</bdi>
                      <span>
                        → <bdi>{title}</bdi>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
              {nameError ? (
                <>
                  <p role="alert">
                    Some names could not be updated. Refresh to check the remaining groups.
                  </p>
                  <div className="actions">{refresh}</div>
                </>
              ) : (
                <div className="actions">
                  <Button variant="secondary" disabled={renaming} onClick={shorten}>
                    Shorten {review.labels.length} group{' '}
                    {review.labels.length === 1 ? 'name' : 'names'}
                  </Button>
                </div>
              )}
            </div>
          )}
        {cleaning ? (
          <p role="status">Updating groups…</p>
        ) : cleanupError ? (
          <>
            <p role="alert">Could not update this group. Refresh to check the current tabs.</p>
            <div className="actions">{refresh}</div>
          </>
        ) : renaming ? (
          <p role="status">Updating names…</p>
        ) : nameError && !stale ? null : stale ? (
          <>
            <h2>{remaining === undefined ? 'Review changed' : 'Timer canceled'}</h2>
            <p role="status">
              {stale === 'settings'
                ? 'Tabbed settings changed.'
                : 'A tab now has a separate timer.'}{' '}
              Refresh to check the current tabs.
            </p>
            <div className="actions">{refresh}</div>
          </>
        ) : error ? (
          <p role="alert">Could not check the tabs. Close this window and try again.</p>
        ) : !review ? (
          <p role="status">Checking open groups…</p>
        ) : result ? (
          <>
            <h2>{result === 'canceled' ? 'Timer canceled' : 'Timer finished'}</h2>
            {result !== 'canceled' && (
              <dl>
                <div>
                  <dt>Put to sleep</dt>
                  <dd>{result.asleep}</dd>
                </div>
                <div>
                  <dt>Skipped</dt>
                  <dd>{result.skipped}</dd>
                </div>
                <div>
                  <dt>Could not sleep</dt>
                  <dd>{result.failed}</dd>
                </div>
              </dl>
            )}
            <p>Chrome settings and your regular timers are unchanged.</p>
            <div className="actions">
              <Button onClick={() => window.close()}>Done</Button>
            </div>
          </>
        ) : remaining !== undefined ? (
          <>
            <h2>
              <Hourglass size={18} aria-hidden="true" />{' '}
              {remaining ? 'Timer running' : 'Checking tabs…'}
            </h2>
            <strong className="countdown" role="timer">
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
            </strong>
            <p>
              Keep this window open. Visiting a tab cancels its one-time sleep. Changing Tabbed
              settings stops the remaining requests.
            </p>
            {regularTimers}
            <div className="actions">
              <Button variant="secondary" onClick={cancel} disabled={!remaining}>
                Cancel timer
              </Button>
            </div>
          </>
        ) : !review.minutes ? (
          <p>Turn on grouped sleep in Tabbed before starting a one-time timer.</p>
        ) : (
          <>
            <RepeatSleep minutes={review.minutes} />
            <h2>Review background tabs</h2>
            <p>
              Start a fresh{' '}
              {review.minutes === 1 ? 'one-minute timer' : review.minutes + '-minute timer'} for the
              untimed tabs in matching website groups with at least two pages. This includes older
              groups.
            </p>
            {regularTimers}
            <label>
              <input
                type="checkbox"
                checked={custom}
                onChange={(e) => setCustom(e.target.checked)}
              />
              Include custom groups
            </label>
            <p>
              {custom
                ? 'Includes mixed websites and single-tab groups, even if you created or edited them.'
                : 'Groups with custom names or mixed websites stay untouched.'}
            </p>
            <dl>
              <div>
                <dt>Grouped tabs in all windows</dt>
                <dd>{review.grouped}</dd>
              </div>
              <div>
                <dt>Already asleep</dt>
                <dd>{review.alreadyAsleep}</dd>
              </div>
              <div>
                <dt>Groups in this timer</dt>
                <dd>{groupCount}</dd>
              </div>
              <div>
                <dt>Tabs in this timer</dt>
                <dd>{targets.length}</dd>
              </div>
              <div>
                <dt>Of these, auto-discard is off</dt>
                <dd>{blocked}</dd>
              </div>
            </dl>
            <p className="review-protection">
              <ShieldCheck size={18} aria-hidden="true" />
              Active, selected, pinned, audible, shared and Keep awake tabs stay protected.
            </p>
            <p className="review-warning">
              Save edits first. Sleeping pages reload on return and can lose unsaved work.{' '}
              {blocked > 0 && 'This allows sleep once even where Chrome has auto-discard off. '}Keep
              this window open until the timer ends.
            </p>
            <div className="actions">
              {refresh}
              <Button disabled={!targets.length} onClick={start}>
                Start timer
              </Button>
            </div>
          </>
        )}
      </section>
    </main>
  )
}
renderPage('Open groups · Tabbed – RAM Saver', <ReviewGroups />)
