import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { BaseWindow, BrowserWindow, nativeImage } from 'electron'

export type TabContents = Electron.WebContents

export type ContextMenuType =
  | 'all'
  | 'page'
  | 'frame'
  | 'selection'
  | 'link'
  | 'editable'
  | 'image'
  | 'video'
  | 'audio'
  | 'launcher'
  | 'browser_action'
  | 'page_action'
  | 'action'

/**
 * Get the extension's properly typed Manifest.
 *
 * I can't seem to get TS's merged type declarations working so I'm using this
 * instead for now.
 */
export const getExtensionManifest = (extension: Electron.Extension): chrome.runtime.Manifest =>
  extension.manifest

export const getExtensionUrl = (extension: Electron.Extension, uri: string) => {
  try {
    return new URL(uri, extension.url).href
  } catch {}
}

export const validateExtensionUrl = (url: string, extension: Electron.Extension) => {
  try {
    url = new URL(url, extension.url).href
  } catch (e) {
    throw new Error('Invalid URL')
  }

  // Chord: websites and their source, its own pages, and empty or made-up ones. Never a file (nor its source), the app's own
  // pages, or a script.
  const allowed =
    /^(https?|view-source:https?|data|about|blob):/i.test(url) || url.startsWith(`chrome-extension://${extension.id}/`)
  if (!allowed) {
    throw new Error('Invalid URL')
  }

  return url
}

export const resolveExtensionPath = (
  extension: Electron.Extension,
  uri: string,
  requestPath?: string,
) => {
  // Resolve any relative paths.
  const relativePath = path.join(requestPath || '/', uri)
  const resPath = path.join(extension.path, relativePath)

  // prevent any parent traversals
  if (!resPath.startsWith(extension.path)) return

  return resPath
}

export const validateExtensionResource = async (extension: Electron.Extension, uri: string) => {
  const resPath = resolveExtensionPath(extension, uri)
  if (!resPath) return

  try {
    await fs.stat(resPath)
  } catch {
    return // doesn't exist
  }

  return resPath
}

export enum ResizeType {
  Exact,
  Up,
  Down,
}

export const matchSize = (
  imageSet: { [key: number]: string },
  size: number,
  match: ResizeType,
): string | undefined => {
  // TODO: match based on size
  const first = parseInt(Object.keys(imageSet).pop()!, 10)
  return imageSet[first]
}

/** Gets the relative path to the extension's default icon. */
export const getIconPath = (
  extension: Electron.Extension,
  iconSize: number = 32,
  resizeType = ResizeType.Up,
) => {
  const manifest = getExtensionManifest(extension)
  const { icons } = manifest

  const default_icon: chrome.runtime.ManifestIcons | undefined = (
    manifest.manifest_version === 3 ? manifest.action : manifest.browser_action
  )?.default_icon

  if (typeof default_icon === 'string') {
    const iconPath = default_icon
    return iconPath
  } else if (typeof default_icon === 'object') {
    const iconPath = matchSize(default_icon, iconSize, resizeType)
    return iconPath
  } else if (typeof icons === 'object') {
    const iconPath = matchSize(icons, iconSize, resizeType)
    return iconPath
  }
}

export const getIconImage = (extension: Electron.Extension) => {
  const iconPath = getIconPath(extension)
  const iconAbsolutePath = iconPath && resolveExtensionPath(extension, iconPath)
  return iconAbsolutePath ? nativeImage.createFromPath(iconAbsolutePath) : undefined
}

/**
 * Linear-time wildcard matcher (`*` matches any sequence of characters, including newlines).
 * Avoids regex backtracking on patterns with repeated `*` wildcards against long URLs or titles.
 */
export const matchesGlob = (pattern: string, text: string): boolean => {
  let p = 0
  let t = 0
  let star = -1
  let match = 0
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === text[t]) {
      p++
      t++
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++
      match = t
    } else if (star !== -1) {
      p = star + 1
      t = ++match
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++
  return p === pattern.length
}

const ALL_URLS_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'file', 'ftp'])
const MATCH_PATTERN = /^(\*|http|https|ws|wss|file|ftp|chrome-extension):\/\/([^/]*)(\/.*)$/is
const AUTHORITY_PATTERN = /^(\[[^\]/]+\]|[^:/@\s]*)(?::(\*|\d+))?$/
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443', ws: '80', wss: '443', ftp: '21' }
const isIpAddress = (host: string) => /^\d+(\.\d+){3}$/.test(host) || host.startsWith('[')
const hasNumericTld = (host: string) => /(?:^|\.)\d+$/.test(host)

const canonicalizeBracketedHost = (host: string): string | null => {
  if (!host.startsWith('[')) return host
  try {
    return new URL(`http://${host}/`).hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * @see https://developer.chrome.com/extensions/match_patterns
 */
export const matchesPattern = (pattern: string, url: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const scheme = parsed.protocol.slice(0, -1).toLowerCase()
  if (pattern === '<all_urls>') return ALL_URLS_SCHEMES.has(scheme)

  const match = MATCH_PATTERN.exec(pattern)
  if (!match) return false
  const [, rawScheme, authority = '', wantPath = '/'] = match
  const wantScheme = rawScheme!.toLowerCase()

  if (wantScheme === '*') {
    if (scheme !== 'http' && scheme !== 'https') return false
  } else if (scheme !== wantScheme) {
    return false
  }

  if (wantScheme === 'file') {
    if (authority !== '') return false
  } else {
    const authMatch = AUTHORITY_PATTERN.exec(authority)
    if (!authMatch) return false
    const wantHost = canonicalizeBracketedHost(authMatch[1]!.toLowerCase())
    if (!wantHost) return false
    const wantPort = authMatch[2]
    if (wantPort !== undefined && wantPort !== '*') {
      if (!(/^(0|[1-9]\d{0,4})$/.test(wantPort) && Number(wantPort) <= 65535)) return false
      const actualPort = parsed.port || DEFAULT_PORTS[scheme] || ''
      if (wantPort !== actualPort) return false
    }
    const host = parsed.hostname.toLowerCase()
    if (host === '' || wantHost === '') return false
    if (wantHost !== '*') {
      if (wantHost.startsWith('*.')) {
        const site = wantHost.slice(2)
        if (site === '' || site.includes('*') || isIpAddress(site) || hasNumericTld(site)) return false
        if (host !== site && !(!isIpAddress(host) && host.endsWith(`.${site}`))) return false
      } else if (wantHost.includes('*') || host !== wantHost) {
        return false
      }
    }
  }

  return matchesGlob(wantPath, `${parsed.pathname}${parsed.search}`)
}

export const matchesTitlePattern = (pattern: string, title: string): boolean =>
  matchesGlob(pattern, title)

export const getAllWindows = () => [...BaseWindow.getAllWindows(), ...BrowserWindow.getAllWindows()]
