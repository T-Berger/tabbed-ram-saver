import { describe, expect, it } from 'vitest'
import { canSleep, matchKey, protectedHost } from '../src/policy'

const baselineTab: chrome.tabs.Tab = {
  id: 1,
  windowId: 1,
  index: 0,
  groupId: -1,
  splitViewId: -1,
  url: 'https://example.com/path?query=value#hash',
  status: 'complete',
  active: false,
  selected: false,
  highlighted: false,
  audible: false,
  discarded: false,
  frozen: false,
  pinned: false,
  incognito: false,
  autoDiscardable: true,
  lastAccessed: Date.now(),
}

describe('matchKey', () => {
  it('uses the host, including subdomain and non-default port, for site matching', () => {
    expect(matchKey('https://Sub.Example.com:8080/path', 'site')).toBe('sub.example.com:8080')
    expect(matchKey('http://example.com:80/other', 'site')).toBe('example.com')
    expect(matchKey(baselineTab.url, 'site')).toBe('example.com')
  })

  it('keeps the query and fragment in the full page URL', () => {
    expect(matchKey(baselineTab.url, 'page')).toBe(baselineTab.url)
    expect(matchKey('http://EXAMPLE.com', 'page')).toBe('http://example.com/')
  })

  it.each([undefined, '', 'not a URL', 'chrome://settings/', 'ftp://example.com', 'file:///path'])(
    'ignores %s in both modes',
    (url) => {
      expect(matchKey(url, 'site')).toBeUndefined()
      expect(matchKey(url, 'page')).toBeUndefined()
    },
  )
})

describe('canSleep', () => {
  it('allows ordinary background tabs regardless of age', () => {
    expect(canSleep(baselineTab, [])).toBe(true)
    expect(canSleep({ ...baselineTab, id: 0, url: 'http://example.com' }, [])).toBe(true)
  })

  it('applies protection to the exact host only', () => {
    expect(canSleep(baselineTab, ['example.com'])).toBe(false)
    expect(canSleep(baselineTab, ['sub.example.com', 'example.com:8080'])).toBe(true)
    expect(canSleep({ ...baselineTab, url: 'https://sub.example.com/' }, ['example.com'])).toBe(
      true,
    )
  })

  const exclusions: Partial<chrome.tabs.Tab>[] = [
    { active: true },
    { highlighted: true },
    { audible: true },
    { discarded: true },
    { pinned: true },
    { incognito: true },
    { status: 'loading' },
    { pendingUrl: 'https://example.com/next' },
    { splitViewId: 0 },
    { autoDiscardable: false },
    { url: 'chrome://settings/' },
    { url: undefined },
    { id: -1 },
    { id: undefined },
  ]

  it.each(exclusions)('skips a tab with %j', (overrides) => {
    expect(canSleep({ ...baselineTab, ...overrides }, [])).toBe(false)
  })
})

describe('protectedHost', () => {
  it.each([
    ['docs.example.test:0443', 'docs.example.test:443'],
    ['[::1]:00443/work', '[::1]:443'],
    ['docs.example.test:00080', 'docs.example.test:80'],
    ['http://docs.example.test:00080', 'docs.example.test'],
    ['https://docs.example.test:0443', 'docs.example.test'],
    ['docs.example.test:443', 'docs.example.test:443'],
    ['http://docs.example.test:443/work', 'docs.example.test:443'],
    ['https://docs.example.test:443/work', 'docs.example.test'],
    ['docs.example.test:80', 'docs.example.test:80'],
    [' LOCALHOST:8080/a path?value=1 ', 'localhost:8080'],
    ['https://example.test/a path?user=someone@example.test', 'example.test'],
    ['[::1]:443', '[::1]:443'],
  ])('keeps only the intended site for %s', (value, expected) => {
    expect(protectedHost(value)).toBe(expected)
  })

  it.each([
    'invalid site',
    'bad%20site',
    'ftp://invalid.test',
    'https://a@b.test',
    'https:///empty',
    '',
  ])('rejects malformed or ambiguous site input %s', (value) =>
    expect(protectedHost(value)).toBeUndefined(),
  )
})
