import { useEffect, useRef } from 'react'
import { Moon } from 'lucide-react'
import { Button } from './ui/button'

export function SleepPrompt({
  delay,
  grouped,
  match,
  replaces,
  close,
  protect,
  enable,
}: {
  delay: string
  grouped: boolean
  match: string
  replaces: boolean
  close: () => void
  protect: () => void
  enable: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    cancel.current?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-info"
    >
      <Moon size={32} className="dialog-icon" aria-hidden="true" />
      <h2 id="confirm-title">{grouped ? 'Group then sleep?' : 'Turn on Auto-sleep?'}</h2>
      <p id="confirm-info">
        {grouped
          ? 'Group tabs by ' +
            match +
            ' in each window now and as pages load. Only background tabs in matching Tabbed groups can sleep after ' +
            delay +
            ' of inactivity.'
          : 'After ' +
            delay +
            ' of inactivity, Tabbed can put background tabs in all windows to sleep.'}{' '}
        Reloading can erase unsaved edits.
        {replaces && (
          <strong>
            {grouped
              ? ' This replaces Auto-sleep for all sites.'
              : ' This replaces grouped sleep and includes ungrouped tabs.'}
          </strong>
        )}
      </p>
      <button className="protect" onClick={protect}>
        Add sites to Keep awake
      </button>
      <div className="actions">
        <Button ref={cancel} variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button onClick={enable}>{grouped ? 'Group then sleep' : 'Turn on Auto-sleep'}</Button>
      </div>
    </dialog>
  )
}
