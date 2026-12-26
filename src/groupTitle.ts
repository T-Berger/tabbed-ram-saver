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
