import { useEffect, useState } from 'react'
import { warningsChanged, type WarningRequest } from '@/platform/groupWarnings'

function request(dismiss?: number[]) {
  return chrome.runtime.sendMessage<WarningRequest, number[] | null>({
    action: 'groupWarnings',
    dismiss,
  })
}

export function useGroupWarnings(tabs: chrome.tabs.Tab[]) {
  const [failed, setFailed] = useState<number[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    let current = true
    function refresh() {
      void request()
        .then((ids) => {
          if (current && ids) setFailed(ids)
        })
        .catch(() => {})
    }
    function onMessage(message: { action?: string }) {
      if (message?.action === warningsChanged) refresh()
    }
    chrome.runtime.onMessage.addListener(onMessage)
    refresh()
    return () => {
      current = false
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [])

  const affected = tabs.filter((tab) => failed.includes(tab.groupId))
  async function dismiss() {
    try {
      const remaining = await request([...new Set(affected.map((tab) => tab.groupId))])
      if (!remaining) throw new Error('No response')
      setFailed(remaining)
      setError(false)
    } catch {
      setError(true)
    }
  }
  return { count: affected.length, dismiss, error }
}
