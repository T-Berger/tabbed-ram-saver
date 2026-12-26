import { expect, it } from 'vitest'
import { groupTitle } from '../src/groupTitle'

it.each([
  ['www.example.com', 'Example'],
  ['www.example.co.uk', 'Example'],
  ['docs.example.org:8443', 'Docs.example:8443'],
  ['www.github.com', '🐙 GitHub'],
  ['www.bahn.de', '🚆 Bahn'],
  ['mail.google.com:8080', '✉️ Gmail:8080'],
  ['youtube.com', '▶️ YouTube'],
  ['docs.google.com', '📄 Docs'],
  ['localhost:4200', 'localhost:4200'],
  ['[::1]:8080', '[::1]:8080'],
  ['127.0.0.1:8080', '127.0.0.1:8080'],
  ['github.com.evil.example', 'Github.com.evil'],
  ['abcdefghijklmnopq.com', 'Abcdefghijklmno…'],
])('uses a compact display label for %s', (host, expected) => {
  expect(groupTitle(host)).toBe(expected)
})
