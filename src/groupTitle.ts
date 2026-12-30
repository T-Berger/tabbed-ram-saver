import { isWebTab, matchKey } from './policy'

// Only the name is used for new groups. Keep historical prefixes solely to
// recognize the exact old label when the user requests a cleanup.
const labels = new Map<string, { name: string; oldPrefix: string }>([
  ['github.com', { name: 'GitHub', oldPrefix: '🐙' }],
  ['gitlab.com', { name: 'GitLab', oldPrefix: '🦊' }],
  ['youtube.com', { name: 'YouTube', oldPrefix: '▶️' }],
  ['music.youtube.com', { name: 'YT Music', oldPrefix: '🎵' }],
  ['chatgpt.com', { name: 'ChatGPT', oldPrefix: '💬' }],
  ['gemini.google.com', { name: 'Gemini', oldPrefix: '✨' }],
  ['openai.com', { name: 'OpenAI', oldPrefix: '◉' }],
  ['platform.openai.com', { name: 'OpenAI', oldPrefix: '⚙️' }],
  ['perplexity.ai', { name: 'Perplexity', oldPrefix: '🔎' }],
  ['studio.youtube.com', { name: 'Studio', oldPrefix: '🎬' }],
  ['chromewebstore.google.com', { name: 'Chrome', oldPrefix: '🛍️' }],
  ['developer.chrome.com', { name: 'Chrome', oldPrefix: '🛠️' }],
  ['stackoverflow.com', { name: 'Stack Overflow', oldPrefix: '💻' }],
  ['outlook.live.com', { name: 'Outlook', oldPrefix: '✉️' }],
  ['outlook.office.com', { name: 'Outlook', oldPrefix: '✉️' }],
  ['app.slack.com', { name: 'Slack', oldPrefix: '💬' }],
  ['discord.com', { name: 'Discord', oldPrefix: '🎮' }],
  ['instagram.com', { name: 'Instagram', oldPrefix: '📷' }],
  ['twitch.tv', { name: 'Twitch', oldPrefix: '🎮' }],
  ['claude.ai', { name: 'Claude', oldPrefix: '✳️' }],
  ['google.com', { name: 'Google', oldPrefix: '🔎' }],
  ['google.de', { name: 'Google', oldPrefix: '🔎' }],
  ['google.co.uk', { name: 'Google', oldPrefix: '🔎' }],
  ['mail.google.com', { name: 'Gmail', oldPrefix: '✉️' }],
  ['meet.google.com', { name: 'Meet', oldPrefix: '📹' }],
  ['photos.google.com', { name: 'Photos', oldPrefix: '📷' }],
  ['translate.google.com', { name: 'Translate', oldPrefix: '💬' }],
  ['calendar.google.com', { name: 'Calendar', oldPrefix: '📅' }],
  ['drive.google.com', { name: 'Drive', oldPrefix: '📁' }],
  ['docs.google.com', { name: 'Docs', oldPrefix: '📄' }],
  ['maps.google.com', { name: 'Maps', oldPrefix: '📍' }],
  ['notion.so', { name: 'Notion', oldPrefix: '📝' }],
  ['reddit.com', { name: 'Reddit', oldPrefix: '💬' }],
  ['linkedin.com', { name: 'LinkedIn', oldPrefix: '💼' }],
  ['amazon.com', { name: 'Amazon', oldPrefix: '🛒' }],
  ['amazon.de', { name: 'Amazon', oldPrefix: '🛒' }],
  ['amazon.co.uk', { name: 'Amazon', oldPrefix: '🛒' }],
  ['bahn.de', { name: 'Bahn', oldPrefix: '🚆' }],
  ['open.spotify.com', { name: 'Spotify', oldPrefix: '🎵' }],
  ['netflix.com', { name: 'Netflix', oldPrefix: '🎬' }],
  ['figma.com', { name: 'Figma', oldPrefix: '🎨' }],
  ['web.whatsapp.com', { name: 'WhatsApp', oldPrefix: '💬' }],
  ['web.telegram.org', { name: 'Telegram', oldPrefix: '💬' }],
  ['teams.microsoft.com', { name: 'Teams', oldPrefix: '💬' }],
  ['x.com', { name: 'X', oldPrefix: '💬' }],
  ['facebook.com', { name: 'Facebook', oldPrefix: '💬' }],
  ['tiktok.com', { name: 'TikTok', oldPrefix: '🎬' }],
  ['ebay.de', { name: 'eBay', oldPrefix: '🛒' }],
  ['ebay.com', { name: 'eBay', oldPrefix: '🛒' }],
  ['booking.com', { name: 'Booking', oldPrefix: '🏨' }],
  ['wikipedia.org', { name: 'Wikipedia', oldPrefix: '📚' }],
  ['en.wikipedia.org', { name: 'Wikipedia', oldPrefix: '📚' }],
  ['de.wikipedia.org', { name: 'Wikipedia', oldPrefix: '📚' }],
])

// Before plain text names, these subdomains had a specific prefix.
const oldSectionPrefixes = new Map([
  ['blog', '✍️'],
  ['calendar', '📅'],
  ['chat', '💬'],
  ['docs', '📄'],
  ['events', '🎟️'],
  ['forum', '💬'],
  ['help', '💡'],
  ['mail', '✉️'],
  ['maps', '📍'],
  ['music', '🎵'],
  ['news', '📰'],
  ['photos', '📷'],
  ['shop', '🛒'],
  ['store', '🛒'],
  ['support', '💡'],
  ['video', '🎬'],
  ['wiki', '📚'],
])

function websiteName(host: string) {
  // Keep local addresses, IPv4/IPv6 literals and explicit ports recognizable.
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(host)) return { title: host }
  const [name, port] = host.split(':')
  if (!name || !name.includes('.')) return { title: host }
  const site = name
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\.(?=[^.]+\.)/, '')
  const suffix = port ? ':' + port : ''
  const known = labels.get(site)
  if (known) return { title: known.name + suffix, oldPrefix: known.oldPrefix }
  const parts = site.split('.')
  if (parts.length > 1) {
    const tld = parts.pop()!
    if (tld.length === 2 && parts.length > 1 && /^(co|com|net|org|ac|gov|edu)$/.test(parts.at(-1)!))
      parts.pop()
  }
  const stem = parts.join('.') || site
  const short = stem.length > 16 ? stem.slice(0, 15) + '…' : stem
  return {
    title: short.charAt(0).toUpperCase() + short.slice(1) + suffix,
    section: parts.length > 1 ? parts[0] : undefined,
  }
}

export function groupTitle(host: string) {
  return websiteName(host).title
}

// Labels are presentation only. Two addresses or exact URLs may have the
// same short name, and a personal group may already use it.
export function availableTitle(base: string, names: Iterable<string | undefined>) {
  const taken = new Set(Array.from(names, (name) => name?.trim().toLowerCase()))
  let title = base
  for (let n = 2; taken.has(title.toLowerCase()); n++) title = base + ' ' + n
  return title
}

// Never infer a site's identity from a display label. Inspect the members,
// then offer to replace only a full hostname or the exact old Tabbed label.
export function labelTarget(group: chrome.tabGroups.TabGroup, members: chrome.tabs.Tab[]) {
  const original = group.title
  const host = matchKey(members[0]?.url, 'site')
  if (!original || !host || group.shared) return
  const { title, oldPrefix, section } = websiteName(host)
  if (title === host || title === original) return
  if (original !== host) {
    const prefix = oldPrefix ?? oldSectionPrefixes.get(section ?? '') ?? '🌐'
    if (original !== prefix + ' ' + title) return
  }
  const ids: number[] = []
  for (const tab of members) {
    if (
      tab.groupId !== group.id ||
      tab.windowId !== group.windowId ||
      !isWebTab(tab) ||
      matchKey(tab.url, 'site') !== host
    )
      return
    ids.push(tab.id)
  }
  return { id: group.id, window: group.windowId, color: group.color, host, original, title, ids }
}

export type LabelTarget = NonNullable<ReturnType<typeof labelTarget>>

export function labelPreview(groups: chrome.tabGroups.TabGroup[], tabs: chrome.tabs.Tab[]) {
  const labels: LabelTarget[] = []
  const names = new Map(groups.map((group) => [group.id, group.title]))
  for (const group of groups) {
    const target = labelTarget(
      group,
      tabs.filter((tab) => tab.groupId === group.id),
    )
    if (!target) continue
    target.title = availableTitle(
      target.title,
      groups
        .filter((g) => g.windowId === group.windowId && g.id !== group.id)
        .map((g) => names.get(g.id)),
    )
    names.set(group.id, target.title)
    labels.push(target)
  }
  return labels
}
