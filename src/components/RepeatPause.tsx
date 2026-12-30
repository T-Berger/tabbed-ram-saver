export function RepeatPause({ count, alone }: { count: number; alone: boolean }) {
  return (
    <>
      <p role="status" className="repeat-status">
        {`Repeat sleep paused for ${count} ${count === 1 ? 'tab' : 'tabs'}`}
      </p>
      <p>
        {alone
          ? 'Add a second tab from the same website to this group to resume repeat sleep. Until then, the approval won’t survive a restart.'
          : 'Repeat sleep resumes when each group has at least two tabs, all from the same website. Paused approvals won’t survive a restart.'}
      </p>
    </>
  )
}
