import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import { matchesGlob, type TabContents } from './common'
import { hasHostAccess, siteAddress } from './site-access'
import { ClickedTabs, tabFor } from './tab-access'

type StoredPermissions = {
  permissions: chrome.runtime.ManifestPermissions[]
  explicitOrigins: string[]
  scriptableOrigins: string[]
  declaredPermissions: chrome.runtime.ManifestPermissions[]
  declaredExplicitOrigins: string[]
  declaredScriptableOrigins: string[]
}

const explicitOriginRegexp = /^(\*|http|https|file|ftp):\/\/([^/]*)(?:\/.*)?$/i
const matchPatternRegexp = /^(\*|http|https|file|ftp):\/\/([^/]*)(\/.*)?$/i
const authorityRegexp = /^(\[[^\]/]+\]|[^:/@\s]*)(?::(\*|\d+))?$/

const isIpAddress = (host: string) => /^\d+(\.\d+){3}$/.test(host) || host.startsWith('[')
const hasNumericTld = (host: string) => /(?:^|\.)\d+$/.test(host)

const canonicalizeHost = (host: string): string | null => {
  if (!host.startsWith('[')) return host
  try {
    return new URL(`http://${host}/`).hostname.toLowerCase()
  } catch {
    return null
  }
}

const isValidHostPattern = (host: string) => {
  if (host === '') return false
  if (host === '*') return true
  const bare = host.startsWith('*.') ? host.slice(2) : host
  return (
    bare !== '' &&
    !bare.includes('*') &&
    (!host.startsWith('*.') || (!isIpAddress(bare) && !hasNumericTld(bare)))
  )
}

const isValidPortPattern = (port: string) =>
  port === '*' || (/^(0|[1-9]\d{0,4})$/.test(port) && Number(port) <= 65535)

const unique = <T>(values: T[]) => [...new Set(values)]

const isOriginPermission = (permission: string) =>
  permission === '<all_urls>' || explicitOriginRegexp.test(permission)

const parseMatchPattern = (pattern: string) => {
  if (pattern === '<all_urls>') {
    return { allUrls: true as const }
  }

  const match = pattern.match(matchPatternRegexp)
  if (!match) return

  const [, rawScheme, authority = '', path = '/'] = match
  const scheme = rawScheme!.toLowerCase()

  if (scheme === 'file') {
    if (authority.includes(':') || /[@\s]/.test(authority)) return
    return { scheme, host: authority.toLowerCase(), port: '*', path }
  }

  const authMatch = authority.match(authorityRegexp)
  if (!authMatch) return
  const host = canonicalizeHost(authMatch[1]!.toLowerCase())
  const port = authMatch[2] ?? '*'
  if (!host || !isValidHostPattern(host) || !isValidPortPattern(port)) return

  return { scheme, host, port, path }
}

const normalizeExplicitOrigin = (pattern: string) => {
  const parsedPattern = parseMatchPattern(pattern)
  if (!parsedPattern) return
  if ('allUrls' in parsedPattern) return pattern

  const portPart = parsedPattern.port === '*' ? '' : `:${parsedPattern.port}`
  return `${parsedPattern.scheme}://${parsedPattern.host}${portPart}/*`
}

const schemeContains = (granted: string, requested: string) =>
  granted === requested || (granted === '*' && ['http', 'https'].includes(requested))

const hostContains = (granted: string, requested: string) => {
  if (granted === '*' || granted === requested) return true
  if (requested === '*') return false

  if (!granted.startsWith('*.')) return false

  const suffix = granted.slice(2)
  if (suffix === '' || isIpAddress(suffix)) return false
  if (requested.startsWith('*.')) {
    const requestedSuffix = requested.slice(2)
    return !isIpAddress(requestedSuffix) && (requestedSuffix === suffix || requestedSuffix.endsWith(`.${suffix}`))
  }

  return !isIpAddress(requested) && (requested === suffix || requested.endsWith(`.${suffix}`))
}

const portContains = (granted: string, requested: string) =>
  granted === '*' || granted === requested

const stripTrailingWildcard = (path: string) => (path.endsWith('*') ? path.slice(0, -1) : path)

const pathContains = (granted: string, requested: string) => {
  const requestedPath = stripTrailingWildcard(requested)

  // Chromium treats `/foo/*` as covering `/foo` for URL pattern containment.
  if (
    granted.length === requestedPath.length + 2 &&
    granted.startsWith(requestedPath) &&
    granted.endsWith('/*')
  ) {
    return true
  }

  return matchesGlob(granted, requestedPath)
}

const explicitOriginContains = (granted: string, requested: string) => {
  const grantedPattern = parseMatchPattern(granted)
  const requestedPattern = parseMatchPattern(requested)
  if (!grantedPattern || !requestedPattern) return false

  if ('allUrls' in grantedPattern) return true
  if ('allUrls' in requestedPattern) return false

  return (
    schemeContains(grantedPattern.scheme, requestedPattern.scheme) &&
    hostContains(grantedPattern.host, requestedPattern.host) &&
    portContains(grantedPattern.port, requestedPattern.port)
  )
}

const scriptableOriginContains = (granted: string, requested: string) => {
  const grantedPattern = parseMatchPattern(granted)
  const requestedPattern = parseMatchPattern(requested)
  if (!grantedPattern || !requestedPattern) return false

  if ('allUrls' in grantedPattern) return true
  if ('allUrls' in requestedPattern) return false

  return (
    schemeContains(grantedPattern.scheme, requestedPattern.scheme) &&
    hostContains(grantedPattern.host, requestedPattern.host) &&
    portContains(grantedPattern.port, requestedPattern.port) &&
    pathContains(grantedPattern.path, requestedPattern.path)
  )
}

// Chord: in Manifest V3, sites are `host_permissions` alone: one among the permissions is nothing, as in Chrome.
const sitesAmong = (manifest: chrome.runtime.Manifest, permissions: string[] | undefined) =>
  manifest.manifest_version === 3 ? [] : (permissions || []).filter(isOriginPermission)

const getRequiredExplicitOrigins = (manifest: chrome.runtime.Manifest) => [
  ...(manifest.host_permissions || []),
  ...sitesAmong(manifest, manifest.permissions),
]

const getOptionalExplicitOrigins = (manifest: chrome.runtime.Manifest) => [
  ...(manifest.optional_host_permissions || []),
  ...sitesAmong(manifest, manifest.optional_permissions),
]

const normalizeOrigins = (origins: string[]) =>
  unique(origins.map((origin) => normalizeExplicitOrigin(origin)).filter(Boolean) as string[])

const filterPermissions = (permissions: string[]) =>
  permissions.filter(
    (permission): permission is chrome.runtime.ManifestPermissions =>
      !isOriginPermission(permission),
  )

const getManifestPermissions = (manifest: chrome.runtime.Manifest): StoredPermissions => {
  const requiredPermissions = manifest.permissions || []
  const optionalPermissions = manifest.optional_permissions || []
  const scriptableOrigins = unique(
    (manifest.content_scripts || []).flatMap((script) => script.matches || []),
  )

  return {
    permissions: filterPermissions(requiredPermissions),
    explicitOrigins: normalizeOrigins(getRequiredExplicitOrigins(manifest)),
    scriptableOrigins,
    declaredPermissions: unique([
      ...filterPermissions(requiredPermissions),
      ...filterPermissions(optionalPermissions),
    ]),
    declaredExplicitOrigins: normalizeOrigins([
      ...getRequiredExplicitOrigins(manifest),
      ...getOptionalExplicitOrigins(manifest),
    ]),
    declaredScriptableOrigins: scriptableOrigins,
  }
}

const getAllOrigins = (permissions: StoredPermissions) =>
  unique([...permissions.explicitOrigins, ...permissions.scriptableOrigins])

const hasOriginAccess = (permissions: StoredPermissions, origin: string) => {
  const requiresExplicitOrigin = permissions.declaredExplicitOrigins.some((declaredOrigin) =>
    explicitOriginContains(declaredOrigin, origin),
  )
  const requiresScriptableOrigin = permissions.declaredScriptableOrigins.some((declaredOrigin) =>
    scriptableOriginContains(declaredOrigin, origin),
  )

  if (!requiresExplicitOrigin && !requiresScriptableOrigin) {
    return false
  }

  const hasExplicitOrigin = !requiresExplicitOrigin
    ? true
    : permissions.explicitOrigins.some((grantedOrigin) =>
        explicitOriginContains(grantedOrigin, origin),
      )
  const hasScriptableOrigin = !requiresScriptableOrigin
    ? true
    : permissions.scriptableOrigins.some((grantedOrigin) =>
        scriptableOriginContains(grantedOrigin, origin),
      )

  return hasExplicitOrigin && hasScriptableOrigin
}

/**
 * This is a very basic implementation of the permissions API. Likely
 * more work will be needed to integrate with the native permissions.
 */
export class PermissionsAPI {
  private permissionMap = new Map</* extensionId */ string, StoredPermissions>()
  private clicked = new ClickedTabs()

  constructor(private ctx: Omit<ExtensionContext, 'permissions'>) {
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()(['permissions.onAdded', 'permissions.onRemoved'], { permission: 'none' })
    handle('permissions.contains', this.contains, { permission: 'none' })
    handle('permissions.getAll', this.getAll, { permission: 'none' })
    handle('permissions.remove', this.remove, { permission: 'none' })
    handle('permissions.request', this.request, { permission: 'none' })

    const sessionExtensions = ctx.session.extensions || ctx.session
    sessionExtensions.getAllExtensions().forEach((ext) => this.processExtension(ext))

    sessionExtensions.on('extension-loaded', (_event, extension) => {
      this.processExtension(extension)
    })

    sessionExtensions.on('extension-unloaded', (_event, extension) => {
      this.permissionMap.delete(extension.id)
      this.clicked.forget(extension.id)
    })
  }

  private processExtension(extension: Electron.Extension) {
    const manifest: chrome.runtime.Manifest = extension.manifest
    this.permissionMap.set(extension.id, getManifestPermissions(manifest))
    for (const changed of this.changedCallbacks) changed(extension.id)
  }

  private changedCallbacks: ((extensionId: string) => void)[] = []
  /**
   * Chord (#732): told as what an extension has is read again. What it set is kept as it's loaded again in one go (`router.keepThrough`), so an API that
   * keeps something set with a permission drops it here, once that's gone.
   */
  onChanged(callback: (extensionId: string) => void) {
    this.changedCallbacks.push(callback)
  }

  /** Chord: whether an extension has an API permission: its manifest's, or an optional one it was given. */
  has(extensionId: string, permission: chrome.runtime.ManifestPermissions) {
    return this.permissionMap.get(extensionId)?.permissions.includes(permission) ?? false
  }

  /**
   * Chord: whether an extension may reach a site: by its host permissions, its manifest's or optional ones it was given.
   * Not by where its content scripts run, as in Chrome.
   */
  canReach(extensionId: string, url: URL | null) {
    return hasHostAccess(this.permissionMap.get(extensionId)?.explicitOrigins ?? [], url)
  }

  /**
   * Chord: a tab as an extension may see it. Its address, title and icon are for one with `tabs`, with access to that site, or
   * whose own page it is, and for one with `activeTab` that was clicked there. The rest is every extension's.
   */
  tabFor(extensionId: string, tab: Partial<chrome.tabs.Tab>): chrome.tabs.Tab {
    const sees = (address: string | undefined) => {
      if (this.has(extensionId, 'tabs') || address?.startsWith(`chrome-extension://${extensionId}/`)) return true
      const site = siteAddress(address)
      return this.canReach(extensionId, site) || this.clicked.has(extensionId, tab.id, site)
    }
    return tabFor(tab, sees) as chrome.tabs.Tab
  }

  /** Chord: you clicked an extension's button, or its menu item, with this tab in front. Only `activeTab` makes anything of it. */
  clickedOn(extensionId: string, tab: TabContents) {
    if (this.has(extensionId, 'activeTab')) this.clicked.add(extensionId, tab)
    // Chord: the app hears your click too, as an extension may ask for more after one (impl.ts' requestPermissions).
    this.ctx.emit('extension-clicked', extensionId)
  }

  private contains = (
    { extension }: ExtensionEvent,
    permissions: chrome.permissions.Permissions,
  ) => {
    const currentPermissions = this.permissionMap.get(extension.id)!
    const hasPermissions = permissions.permissions
      ? permissions.permissions.every((permission) =>
          currentPermissions.permissions.includes(permission),
        )
      : true
    const hasOrigins = permissions.origins
      ? permissions.origins.every((origin) => hasOriginAccess(currentPermissions, origin))
      : true
    return hasPermissions && hasOrigins
  }

  private getAll = ({ extension }: ExtensionEvent) => {
    const permissions = this.permissionMap.get(extension.id)!
    return {
      permissions: permissions.permissions,
      origins: getAllOrigins(permissions),
    }
  }

  private remove = ({ extension }: ExtensionEvent, permissions: chrome.permissions.Permissions) => {
    // TODO
    return true
  }

  private request = async (
    event: ExtensionEvent,
    request: chrome.permissions.Permissions,
  ) => {
    const { extension } = event
    const permissions = this.permissionMap.get(extension.id)!
    const declaredPermissions = new Set(permissions.declaredPermissions)

    // Chord: an app that answers itself looks for your click first, and at what's asked for after that (impl.ts).
    if (!this.ctx.store.asksItself && request.permissions && !request.permissions.every((p) => declaredPermissions.has(p))) {
      throw new Error('Permissions request includes undeclared permission')
    }

    if (
      !this.ctx.store.asksItself &&
      request.origins &&
      !request.origins.every((origin) =>
        permissions.declaredExplicitOrigins.some((declaredOrigin) =>
          explicitOriginContains(declaredOrigin, origin),
        ),
      )
    ) {
      throw new Error('Permissions request includes undeclared origin')
    }

    const granted = await this.ctx.store.requestPermissions(extension, request, event)
    if (!granted) return false

    if (request.origins) {
      for (const origin of request.origins) {
        const normalizedOrigin = normalizeExplicitOrigin(origin)
        if (
          normalizedOrigin &&
          !permissions.explicitOrigins.some((grantedOrigin) =>
            explicitOriginContains(grantedOrigin, normalizedOrigin),
          )
        ) {
          permissions.explicitOrigins.push(normalizedOrigin)
        }
      }
    }
    if (request.permissions) {
      for (const permission of request.permissions) {
        if (!permissions.permissions.includes(permission)) {
          permissions.permissions.push(permission)
        }
      }
    }
    return true
  }
}
