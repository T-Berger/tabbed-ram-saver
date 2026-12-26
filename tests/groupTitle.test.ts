import { expect, it } from 'vitest'
import { groupTitle } from '../src/groupTitle'

it.each([
  ['www.example.com', '🌐 Example'],
  ['www.example.de', '🌐 Example'],
  ['www.example.co.uk', '🌐 Example'],
  ['WWW.EXAMPLE.COM.', '🌐 Example'],
  ['www.example.com.au:8080', '🌐 Example:8080'],
  ['docs.example.org:8443', '📄 Docs.example:8443'],
  ['shop.example.de', '🛒 Shop.example'],
  ['blog.example.co.uk', '✍️ Blog.example'],
  ['store.com.au', '🌐 Store'],
  ['shop.io', '🌐 Shop'],
  ['example.news', '🌐 Example'],
  ['news.example.com', '📰 News.example'],
  ['mail.example.de', '✉️ Mail.example'],
  ['www.google.de', '🔎 Google'],
  ['web.whatsapp.com', '💬 WhatsApp'],
  ['www.github.com', '🐙 GitHub'],
  ['www.bahn.de', '🚆 Bahn'],
  ['mail.google.com:8080', '✉️ Gmail:8080'],
  ['youtube.com', '▶️ YouTube'],
  ['docs.google.com', '📄 Docs'],
  ['localhost:4200', 'localhost:4200'],
  ['[::1]:8080', '[::1]:8080'],
  ['127.0.0.1:8080', '127.0.0.1:8080'],
  ['github.com.evil.example', '🌐 Github.com.evil'],
  ['notgithub.com', '🌐 Notgithub'],
  ['abcdefghijklmnopq.com', '🌐 Abcdefghijklmno…'],
])('uses a compact display label for %s', (host, expected) => {
  expect(groupTitle(host)).toBe(expected)
})
