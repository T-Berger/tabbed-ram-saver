import { useRef, useState } from 'react'
import { ArrowLeft, Plus, ShieldCheck, X } from 'lucide-react'
import { Button } from './ui/button'
import { protectedHost } from '@/policy'

export function KeepAwake({
  hosts,
  current,
  onSave,
  back,
}: {
  hosts: string[]
  current?: string
  onSave: (hosts: string[]) => Promise<boolean>
  back: () => void
}) {
  const [site, setSite] = useState(current ?? '')
  const input = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const value = site.trim()
  const host = protectedHost(value)
  const exists = !!host && hosts.includes(host)
  const invalid = !!value && !host

  async function update(list: string[], added: boolean) {
    setSaving(true)
    if (await onSave(list)) {
      if (added) setSite('')
      setMessage(added ? 'Added to Keep awake.' : 'Site removed.')
      input.current?.focus()
    } else setMessage('')
    setSaving(false)
  }

  return (
    <div
      className="editor"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          back()
        }
      }}
    >
      <div className="subhead">
        <Button variant="ghost" size="icon" aria-label="Back" onClick={back}>
          <ArrowLeft size={20} />
        </Button>
        <h2>Keep awake</h2>
      </div>
      <p>Tabbed skips these sites during manual and automatic sleep. Add subdomains separately.</p>
      <form
        className="actions"
        onSubmit={(event) => {
          event.preventDefault()
          if (host && !exists && !saving) void update([host, ...hosts], true)
        }}
      >
        <input
          ref={input}
          type="text"
          autoFocus
          aria-label="Website"
          aria-invalid={invalid}
          aria-describedby="site-hint"
          placeholder="example.com"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={site}
          onChange={(e) => {
            setSite(e.target.value)
            setMessage('')
          }}
        />
        <Button type="submit" disabled={!host || exists || saving}>
          <Plus size={16} /> Add site
        </Button>
      </form>
      <p id="site-hint" role="status" className={invalid ? 'invalid' : ''}>
        {invalid
          ? 'Enter a valid website or web address.'
          : exists
            ? 'This site is already on your list.'
            : host
              ? 'Only ' + host + ' will be saved.'
              : message || 'Paste a link or type a website.'}
      </p>
      <div className="site-heading">
        Protected sites <span>{hosts.length}</span>
      </div>
      {hosts.length ? (
        <ul className="hosts">
          {hosts.map((value) => (
            <li key={value}>
              <ShieldCheck size={19} className="rule-icon" aria-hidden="true" />
              <span title={value}>{value}</span>
              <Button
                size="icon"
                variant="ghost"
                disabled={saving}
                aria-label={'Remove ' + value}
                onClick={() =>
                  void update(
                    hosts.filter((h) => h !== value),
                    false,
                  )
                }
              >
                <X size={17} />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <ShieldCheck size={26} className="rule-icon" aria-hidden="true" />
          <p>Keep drafts, calls and uploads awake by adding their sites here.</p>
        </div>
      )}
    </div>
  )
}
