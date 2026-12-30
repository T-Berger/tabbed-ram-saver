import { useRef, useState } from 'react'
import { ChevronRight, Moon, Search, Sun, X } from 'lucide-react'
import { Button } from './ui/button'
import { matchKey } from '@/policy'

export function SleepingTabs({ tabs, total }: { tabs: chrome.tabs.Tab[]; total: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const count = tabs.length

  return (
    <>
      <button
        type="button"
        className="sleep-summary"
        aria-haspopup="dialog"
        aria-label={`View sleeping tabs, ${count} asleep, ${total} in this window`}
        onClick={() => {
          setOpen(true)
          dialog.current?.showModal()
        }}
      >
        <span className={count >= 100 ? 'stat compact' : 'stat'}>
          <strong>{count}</strong> {count < 1000 && (count === 1 ? 'tab' : 'tabs')} asleep
        </span>
        <span className="total">
          <span>{total} in this window</span>
          <span className="view-list">
            View list <ChevronRight size={14} aria-hidden="true" />
          </span>
        </span>
      </button>
      <dialog
        ref={dialog}
        className="sleep-list"
        aria-labelledby="sleep-list-title"
        onClose={() => setOpen(false)}
      >
        <div className="sleep-heading">
          <Moon className="rule-icon" size={20} aria-hidden="true" />
          <h2 id="sleep-list-title">Sleeping tabs</h2>
          <span className="sleep-count" aria-live="polite">
            {count}
          </span>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Close list"
            onClick={() => dialog.current?.close()}
          >
            <X size={19} />
          </Button>
        </div>
        {open && <SleepingList tabs={tabs} />}
      </dialog>
    </>
  )
}

function SleepingList({ tabs }: { tabs: chrome.tabs.Tab[] }) {
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [waking, setWaking] = useState(false)
  const search = query.trim().toLowerCase()

  async function wake(tab: chrome.tabs.Tab) {
    if (waking || tab.id === undefined) return
    setWaking(true)
    setError('')
    try {
      // A stale row must never reopen a closed page or switch to a moved tab.
      const current = await chrome.tabs.get(tab.id)
      if (!current.discarded || current.windowId !== tab.windowId || current.url !== tab.url) {
        setError('This tab changed. Choose a tab from the updated list.')
        return
      }
      await chrome.tabs.update(tab.id, { active: true })
    } catch {
      setError('Could not wake this tab. It may have been closed.')
    } finally {
      setWaking(false)
    }
  }

  if (!tabs.length) {
    return <p className="no-sleepers">No tabs are asleep in this window.</p>
  }

  const rows = tabs
    .map((tab) => {
      const host = matchKey(tab.url, 'site')
      // Chrome sometimes uses the address as a missing page title.
      const label = tab.title?.trim()
      const title =
        !label ||
        label === tab.url ||
        /^(?:https?|file):\/\//i.test(label) ||
        (host && label.startsWith(host + '/'))
          ? 'Untitled tab'
          : label
      return { tab, title, host }
    })
    .filter(
      ({ title, host }) =>
        !search || title.toLowerCase().includes(search) || host?.includes(search),
    )

  return (
    <>
      <label className="sleep-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search sleeping tabs"
          placeholder="Search by title or site"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {rows.length ? (
        <ul aria-label="Sleeping tabs in this window">
          {rows.map(({ tab, title, host }) => (
            <li key={tab.id}>
              <button
                type="button"
                title={title}
                disabled={waking || tab.id === undefined}
                onClick={() => void wake(tab)}
              >
                <span className="sleep-page">
                  <bdi>{title}</bdi>
                  <span className="sleep-site">
                    {host && host !== title && <bdi>{host}</bdi>}
                    <span>Tab {tab.index + 1}</span>
                  </span>
                </span>
                <span className="wake">
                  <Sun size={16} aria-hidden="true" />
                  Wake
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="no-sleepers">No sleeping tabs match your search.</p>
      )}
    </>
  )
}
