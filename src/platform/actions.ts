export interface Request {
  action: 'sleep' | 'group'
  windowId: number
  targets?: { id: number; url: string; lastAccessed: number }[]
}

export interface Result {
  changed: number
  failed: number
  detailsFailed?: number
}

export async function runAction(request: Request) {
  const result = await chrome.runtime.sendMessage<Request, Result | null>(request)
  if (!result) throw new Error('Tab action failed')
  return result
}
