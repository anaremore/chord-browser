// Chord: which sites an extension may reach, as Chrome's host permissions say. New file, not from upstream. See
// CHORD-CHANGES.md in this package.

const PATTERN = /^(\*|https?):\/\/(\[[^\]/]*\]|[^:/]*)(?::(\*|\d+))?(?:\/.*)?$/i
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443' }

/** An address with numbers for a name, which has no subdomains: `*.0.0.1` isn't 127.0.0.1. */
const isIpAddress = (host: string) => /^\d+(\.\d+){3}$/.test(host) || host.startsWith('[')

/** An address a site can have, read once, as Chromium reads it; null for anything else. What's asked of Electron is this. */
export function siteAddress(address: unknown): URL | null {
  if (typeof address !== 'string') return null
  try {
    const url = new URL(address)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

const covers = (pattern: string, url: URL): boolean => {
  if (pattern === '<all_urls>') return true
  const match = PATTERN.exec(pattern)
  if (!match) return false
  const scheme = url.protocol.slice(0, -1)
  const [, wantScheme, wantHost, wantPort] = match
  if (wantScheme !== '*' && wantScheme!.toLowerCase() !== scheme) return false
  if (wantPort !== undefined && wantPort !== '*' && wantPort !== (url.port || DEFAULT_PORTS[scheme])) return false
  const host = url.hostname
  const want = wantHost!.toLowerCase()
  if (host === '' || want === '') return false
  if (want === '*') return true
  if (!want.startsWith('*.')) return want === host
  const site = want.slice(2)
  return site !== '' && (host === site || (!isIpAddress(host) && host.endsWith(`.${site}`)))
}

/**
 * Whether an extension's host permissions (match patterns) cover a site. Websites only (http and https), by the address's
 * own parts, never its text; a pattern's path counts for nothing, as in Chrome, and its port only if it has one.
 */
export function hasHostAccess(hostPermissions: readonly string[], url: URL | null): boolean {
  if (!url || !(url.protocol === 'http:' || url.protocol === 'https:')) return false
  return hostPermissions.some((pattern) => covers(pattern, url))
}

/**
 * The address a cookie counts as (Chromium's `CookieOriginToURL`): its domain without the leading dot, over https if it's a
 * Secure one. So a cookie for all of `a.test` needs access to `a.test` itself, not to one of its subdomains. Null for one
 * with no domain.
 */
export function cookieAddress(cookie: { domain?: string; secure?: boolean }): URL | null {
  const domain = (cookie.domain ?? '').replace(/^\./, '')
  return domain === '' ? null : siteAddress(`${cookie.secure ? 'https' : 'http'}://${domain}/`)
}
