import { isWebTab, matchKey } from './policy'

// Native group chips support text and a color. These symbols are local text,
// never a request to a favicon service. Only match the exact known hostname.
const labels = new Map([
  ['github.com', '🐙 GitHub'],
  ['gitlab.com', '🦊 GitLab'],
  ['youtube.com', '▶️ YouTube'],
  ['music.youtube.com', '🎵 YT Music'],
  ['chatgpt.com', '💬 ChatGPT'],
  ['gemini.google.com', '✨ Gemini'],
  ['openai.com', '◉ OpenAI'],
  ['platform.openai.com', '⚙️ OpenAI'],
  ['perplexity.ai', '🔎 Perplexity'],
  ['studio.youtube.com', '🎬 Studio'],
  ['chromewebstore.google.com', '🛍️ Chrome'],
  ['developer.chrome.com', '🛠️ Chrome'],
  ['stackoverflow.com', '💻 Stack Overflow'],
  ['outlook.live.com', '✉️ Outlook'],
  ['outlook.office.com', '✉️ Outlook'],
  ['app.slack.com', '💬 Slack'],
  ['discord.com', '🎮 Discord'],
  ['instagram.com', '📷 Instagram'],
  ['twitch.tv', '🎮 Twitch'],
  ['claude.ai', '✳️ Claude'],
  ['google.com', '🔎 Google'],
  ['mail.google.com', '✉️ Gmail'],
  ['calendar.google.com', '📅 Calendar'],
  ['drive.google.com', '📁 Drive'],
  ['docs.google.com', '📄 Docs'],
  ['maps.google.com', '📍 Maps'],
  ['notion.so', '📝 Notion'],
  ['reddit.com', '💬 Reddit'],
  ['linkedin.com', '💼 LinkedIn'],
  ['amazon.com', '🛒 Amazon'],
  ['amazon.de', '🛒 Amazon'],
  ['bahn.de', '🚆 Bahn'],
  ['open.spotify.com', '🎵 Spotify'],
  ['netflix.com', '🎬 Netflix'],
  ['figma.com', '🎨 Figma'],
])

export function groupTitle(host: string) {
  // Keep local addresses, IPv4/IPv6 literals and explicit ports recognizable.
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(host)) return host
  const [name, port] = host.split(':')
  if (!name || !name.includes('.')) return host
  const site = name.replace(/\.$/, '').replace(/^www\.(?=[^.]+\.)/, '')
  const suffix = port ? ':' + port : ''
  const known = labels.get(site)
  if (known) return known + suffix
  const parts = site.split('.')
  if (parts.length > 1) {
    const tld = parts.pop()!
    if (tld.length === 2 && parts.length > 1 && /^(co|com|net|org|ac|gov|edu)$/.test(parts.at(-1)!))
      parts.pop()
  }
  const stem = parts.join('.') || site
  const short = stem.length > 16 ? stem.slice(0, 15) + '…' : stem
  return short.charAt(0).toUpperCase() + short.slice(1) + suffix
}

// A full website label is safe to offer for shortening only when every tab
// confirms it. Even a single remaining tab can qualify for a label change.
export function labelTarget(group: chrome.tabGroups.TabGroup, members: chrome.tabs.Tab[]) {
  const host = group.title
  if (!host || group.shared || !members.length) return
  const title = groupTitle(host)
  if (title === host) return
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
  return { id: group.id, window: group.windowId, color: group.color, host, title, ids }
}

export type LabelTarget = NonNullable<ReturnType<typeof labelTarget>>

export function labelPreview(groups: chrome.tabGroups.TabGroup[], tabs: chrome.tabs.Tab[]) {
  const labels: LabelTarget[] = []
  for (const group of groups) {
    const target = labelTarget(
      group,
      tabs.filter((tab) => tab.groupId === group.id),
    )
    if (target) labels.push(target)
  }
  return labels
}
