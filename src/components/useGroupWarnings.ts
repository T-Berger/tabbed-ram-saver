import { useCallback, useEffect, useRef, useState } from 'react'
import { warningsChanged, type WarningRequest } from '@/platform/groupWarnings'

async function request(dismiss?: number[]) {
  try {
    return await chrome.runtime.sendMessage<WarningRequest, number[] | null>({
      action: 'groupWarnings',
      dismiss,
    })
  } catch {
    return null
  }
}

export function useGroupWarnings(tabs: chrome.tabs.Tab[]) {
  const [failed, setFailed] = useState<number[]>([])
  const [readError, setReadError] = useState(false)
  const [dismissErrors, setDismissErrors] = useState<number[]>([])
  const revision = useRef(0)

  const refresh = useCallback(async () => {
    const current = ++revision.current
    for (let attempt = 0; attempt < 2; attempt++) {
      const ids = await request()
      if (current !== revision.current) return
      if (ids) {
        setFailed(ids)
        setReadError(false)
        setDismissErrors((previous) => previous.filter((id) => ids.includes(id)))
        return
      }
    }
    // Keep the last known warnings until the worker responds.
    setReadError(true)
  }, [])

  useEffect(() => {
    function onMessage(message: { action?: string }) {
      if (message?.action === warningsChanged) void refresh()
    }
    chrome.runtime.onMessage.addListener(onMessage)
    void refresh()
    return () => {
      revision.current += 1
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [refresh])

  const affected = tabs.filter((tab) => failed.includes(tab.groupId))
  async function dismiss() {
    // Successful dismissal can trigger a newer refresh before its own reply.
    const current = ++revision.current
    const ids = [...new Set(affected.map((tab) => tab.groupId))]
    const remaining = await request(ids)
    if (current !== revision.current) return
    if (!remaining) {
      setDismissErrors(ids)
      return
    }
    setDismissErrors([])
    setFailed(remaining)
    setReadError(false)
  }
  const error = affected.some((tab) => dismissErrors.includes(tab.groupId))
  return { count: affected.length, dismiss, error, readError, retry: refresh }
}
