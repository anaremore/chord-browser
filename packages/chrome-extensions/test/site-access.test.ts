// Chord: which sites an extension may reach, and the address a cookie counts as (src/browser/api/site-access.ts).
import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ BaseWindow: {}, BrowserWindow: {}, nativeImage: {} }))
import { matchesGlob, matchesPattern, matchesTitlePattern } from '../src/browser/api/common'
import { cookieAddress, hasHostAccess, siteAddress } from '../src/browser/api/site-access'

describe('a host permission', () => {
  it.each<[string, string, boolean]>([
    ['https://a.test/*', 'https://a.test/', true],
    ['https://a.test/*', 'https://a.test/deep/page?q', true],
    ['https://a.test/only/*', 'https://a.test/other', true], // The path counts for nothing.
    ['https://a.test', 'https://a.test/', true],
    ['HTTPS://A.Test/*', 'https://a.test/', true],
    ['https://a.test/*', 'http://a.test/', false],
    ['http://a.test/*', 'https://a.test/', false],
    ['*://a.test/*', 'http://a.test/', true],
    ['*://a.test/*', 'https://a.test/', true],
    ['*://a.test/*', 'ftp://a.test/', false],
    ['ftp://a.test/*', 'ftp://a.test/', false],
    ['https://a.test/*', 'https://www.a.test/', false],
    ['https://*.a.test/*', 'https://www.a.test/', true],
    ['https://*.a.test/*', 'https://x.www.a.test/', true],
    ['https://*.a.test/*', 'https://a.test/', true],
    ['https://*.a.test/*', 'https://nota.test/', false],
    ['https://*.a.test/*', 'https://a.test.evil.test/', false],
    ['https://www.a.test/*', 'https://a.test/', false],
    ['https://*/*', 'https://any.test/', true],
    ['https://*/*', 'http://any.test/', false],
    ['*://*/*', 'http://any.test/', true],
    ['<all_urls>', 'http://any.test/', true],
    ['<all_urls>', 'https://any.test/', true],
    ['<all_urls>', 'file:///etc/hosts', false],
    ['<all_urls>', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/', false],
    ['<all_urls>', 'chord://settings/', false],
    ['<all_urls>', 'about:blank', false],
    ['<all_urls>', 'data:text/html,x', false],
    ['*://*/*', 'file:///etc/hosts', false],
    ['file:///*', 'file:///etc/hosts', false],
    // Ports.
    ['http://a.test/*', 'http://a.test:8080/', true],
    ['http://a.test:8080/*', 'http://a.test:8080/', true],
    ['http://a.test:8080/*', 'http://a.test/', false],
    ['http://a.test:80/*', 'http://a.test/', true],
    ['https://a.test:443/*', 'https://a.test/', true],
    ['http://a.test:*/*', 'http://a.test:9/', true],
    // Addresses with numbers have no subdomains.
    ['http://127.0.0.1/*', 'http://127.0.0.1/', true],
    ['http://*.0.0.1/*', 'http://127.0.0.1/', false],
    ['http://[::1]/*', 'http://[::1]/', true],
    ['http://[::1]:80/*', 'http://[::1]/', true],
    // Tricks with the address.
    ['https://a.test/*', 'https://a.test@evil.test/', false],
    ['https://a.test/*', 'https://evil.test/https://a.test/', false],
    ['https://a.test/*', 'https://evil.test#a.test', false],
    ['https://a.test/*', 'https://a.test./', false],
    ['https://a.test/*', 'https://xn--a-.test/', false],
    ['https://*.evil.test/*', 'https://bank.test?.evil.test/', false],
    ['https://*.evil.test/*', 'https://bank.test#.evil.test/', false],
    ['https://*.evil.test/*', 'https://bank.test\\.evil.test/', false],
    ['https://*.evil.test/*', 'https://bank.test/.evil.test/', false],
    ['https://a.test/*', 'HTTPS://A.TEST/', true],
    ['https://a.test/*', ' https://a.test/', true],
    ['https://a.test/*', 'https:a.test', true],
    ['https://xn--bcher-kva.test/*', 'https://bücher.test/', true],
    ['http://127.0.0.1/*', 'http://0x7f.1/', true],
    // Not patterns.
    ['*', 'https://a.test/', false],
    ['a.test', 'https://a.test/', false],
    ['cookies', 'https://a.test/', false],
    ['https://*a.test/*', 'https://xa.test/', false],
    ['https://*./*', 'https://a.test/', false],
    ['https:///*', 'https://a.test/', false],
    ['', 'https://a.test/', false],
  ])('%s and %s: %s', (pattern, address, covered) => {
    expect(hasHostAccess([pattern], siteAddress(address))).toBe(covered)
  })

  it('any one of them is enough; none is none', () => {
    const a = siteAddress('https://a.test/')
    expect(hasHostAccess(['https://b.test/*', 'https://a.test/*'], a)).toBe(true)
    expect(hasHostAccess([], a)).toBe(false)
    expect(hasHostAccess(['<all_urls>'], null)).toBe(false)
  })

  it.each([undefined, null, 5, {}, ['https://a.test/'], '', 'not an address', '/path', 'javascript:1', 'blob:https://a.test/x', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'])('%j isn’t a site', (address) => {
    expect(siteAddress(address)).toBeNull()
  })

  it('an address is read once: what’s asked for is what was checked', () => {
    expect(siteAddress('https:\\\\a.test\\x')!.href).toBe('https://a.test/x')
    expect(siteAddress('https://bank.test?.evil.test/')!.hostname).toBe('bank.test')
  })
})

describe('the address a cookie counts as', () => {
  it.each([
    [{ domain: 'a.test', secure: true }, 'https://a.test/'],
    [{ domain: 'a.test', secure: false }, 'http://a.test/'],
    [{ domain: 'a.test' }, 'http://a.test/'],
    [{ domain: '.a.test', secure: true }, 'https://a.test/'],
    [{ domain: '' }, null],
    [{}, null],
  ])('%j: %s', (cookie, address) => {
    expect(cookieAddress(cookie)?.href ?? null).toBe(address)
  })

  it('a cookie for a whole site needs access to the site itself, as in Chrome, not to one part of it', () => {
    const wide = cookieAddress({ domain: '.a.test', secure: true })
    expect(hasHostAccess(['https://mail.a.test/*'], wide)).toBe(false)
    expect(hasHostAccess(['https://*.a.test/*'], wide)).toBe(true)
  })
})

describe('a match pattern for tabs.query', () => {
  it.each<[string, string, boolean]>([
    ['https://*.a.test/*', 'https://a.test/', true],
    ['https://*.a.test/*', 'https://www.a.test/chart?v=1#top', true],
    ['https://*.a.test/chart*', 'https://a.test/chart?symbol=1#top', true],
    ['https://*.a.test/chart*', 'https://a.test/other#chart', false],
    ['https://*.a.test/*', 'https://evil.test/?next=.a.test/', false],
    ['https://*.a.test/*', 'https://a.test.evil.test/', false],
    ['https://*.a.test/*', 'https://nota.test/', false],
    ['http://127.0.0.1/*', 'http://127.0.0.1:8765/api', true],
    ['http://127.0.0.1:8765/api*', 'http://127.0.0.1:8765/api?q=1', true],
    ['http://127.0.0.1:8765/*', 'http://127.0.0.1/', false],
    ['http://127.0.0.1:80/*', 'http://127.0.0.1/', true],
    ['http://*.0.0.1/*', 'http://127.0.0.1/', false],
    ['http://[0:0::1]:8080/*', 'http://[::1]:8080/x', true],
    ['http://user@a.test/*', 'http://a.test/', false],
    ['*://*.a.test/*', 'http://a.test/', true],
    ['*://*.a.test/*', 'https://sub.a.test/', true],
    ['*://*.a.test/*', 'ws://a.test/', false],
    ['<all_urls>', 'https://a.test/', true],
    ['<all_urls>', 'file:///tmp/x.html', true],
    ['<all_urls>', 'wss://a.test/socket', true],
    ['<all_urls>', 'chord://settings/', false],
    ['<all_urls>', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/p.html', false],
    ['<all_urls>', 'about:blank', false],
    ['<all_urls>', 'data:text/html,hi', false],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/*', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/p.html#top', true],
    ['https://a.test', 'https://a.test/', false],
    ['not a pattern', 'https://a.test/', false],
  ])('%s and %s: %s', (pattern, address, matched) => {
    expect(matchesPattern(pattern, address)).toBe(matched)
  })

  it('matches repeated * wildcards in linear time on 10k-character paths and titles without backtracking hangs', () => {
    const longAs = 'a'.repeat(10_000)
    expect(matchesGlob('/*a*a*a*a*a*a*a*a!', `/${longAs}`)).toBe(false)
    expect(matchesGlob('/*a*a*a*a*a*a*a*a!', `/${longAs}!`)).toBe(true)
    expect(matchesPattern('https://a.test/*a*a*a*a*a*a*a*a!', `https://a.test/${longAs}`)).toBe(false)
    expect(matchesTitlePattern('*a*a*a*a*a*a*a*a!', longAs)).toBe(false)
  })
})
