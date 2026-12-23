// Modified by Chord contributors, 2026-12-03: the cookies permission, and access to the cookie's site, for every call and event. See CHORD-CHANGES.md in this package.
import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import { cookieAddress, siteAddress } from './site-access'

enum CookieStoreID {
  Default = '0',
  Incognito = '1',
}

type CookieChangeCause = chrome.cookies.CookieChangeInfo['cause']

const onChangedCauseTranslation: Record<string, CookieChangeCause> = {
  'expired-overwrite': 'expired_overwrite',
}

const createCookieDetails = (cookie: Electron.Cookie): chrome.cookies.Cookie => ({
  ...cookie,
  domain: cookie.domain || '',
  hostOnly: Boolean(cookie.hostOnly),
  session: Boolean(cookie.session),
  path: cookie.path || '',
  httpOnly: Boolean(cookie.httpOnly),
  secure: Boolean(cookie.secure),
  storeId: CookieStoreID.Default,
})

export class CookiesAPI {
  private get cookies() {
    return this.ctx.session.cookies
  }

  constructor(private ctx: ExtensionContext) {
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()('cookies.onChanged', { permission: 'cookies' })
    const opts = { permission: 'cookies' } as const
    handle('cookies.get', this.get.bind(this), opts)
    handle('cookies.getAll', this.getAll.bind(this), opts)
    handle('cookies.set', this.set.bind(this), opts)
    handle('cookies.remove', this.remove.bind(this), opts)
    handle('cookies.getAllCookieStores', this.getAllCookieStores.bind(this), opts)

    this.cookies.addListener('changed', this.onChanged)
  }

  /**
   * Chord: what an extension asks cookies for, checked: an address, of a site it can reach. Read once, and Electron is asked
   * for that same address: one with none would be every site's. There's one store, and partitioned cookies can't be told
   * apart, so any other store or a partition is refused rather than ignored.
   */
  private siteOf({ extension }: ExtensionEvent, details: { url?: unknown; storeId?: unknown; partitionKey?: unknown }) {
    this.checkStore(details)
    const url = siteAddress(details?.url)
    if (!url || !this.ctx.permissions.canReach(extension.id, url)) {
      throw new Error(`No host permissions for cookies at url: "${String(details?.url)}".`)
    }
    return url.href
  }

  private checkStore(details: { storeId?: unknown; partitionKey?: unknown }) {
    const { storeId, partitionKey } = details ?? {}
    if (storeId !== undefined && storeId !== null && storeId !== CookieStoreID.Default) {
      throw new Error(`Invalid cookie store id: "${String(storeId)}".`)
    }
    // One with no site in it names no partition.
    const { topLevelSite } = (partitionKey ?? {}) as { topLevelSite?: unknown }
    if (topLevelSite !== undefined && topLevelSite !== null) throw new Error('Partitioned cookies are not supported.')
  }

  /** Chord: whether an extension may see a cookie: by the cookie's own site. */
  private canSee(extensionId: string, cookie: Electron.Cookie) {
    return this.ctx.permissions.canReach(extensionId, cookieAddress(cookie))
  }

  private async get(
    event: ExtensionEvent,
    details: chrome.cookies.CookieDetails,
  ): Promise<chrome.cookies.Cookie | null> {
    const url = this.siteOf(event, details)
    const cookies = await this.cookies.get({ url, name: String(details.name) })

    // TODO: If more than one cookie of the same name exists for the given URL,
    // the one with the longest path will be returned. For cookies with the
    // same path length, the cookie with the earliest creation time will be returned.
    return cookies.length > 0 ? createCookieDetails(cookies[0]) : null
  }

  private async getAll(
    event: ExtensionEvent,
    details: chrome.cookies.GetAllDetails,
  ): Promise<chrome.cookies.Cookie[]> {
    const asked = details ?? {}
    this.checkStore(asked)
    // Of a site it can't reach, none, rather than refused: as Chrome, which only leaves out what's out of reach here.
    const url = asked.url === undefined || asked.url === null ? undefined : siteAddress(asked.url)
    if (url === null) throw new Error(`Invalid url: "${String(asked.url)}".`)
    const cookies = await this.cookies.get({
      ...(url ? { url: url.href } : {}),
      name: asked.name,
      domain: asked.domain,
      path: asked.path,
      secure: asked.secure,
      session: asked.session,
    })

    return cookies.filter((cookie) => this.canSee(event.extension.id, cookie)).map(createCookieDetails)
  }

  private async set(
    event: ExtensionEvent,
    details: chrome.cookies.SetDetails,
  ): Promise<chrome.cookies.Cookie | null> {
    const url = this.siteOf(event, details)
    const { name, value, domain, path, secure, httpOnly, sameSite, expirationDate } = details
    await this.cookies.set({ url, name, value, domain, path, secure, httpOnly, sameSite, expirationDate })
    const cookies = await this.cookies.get({ url, name: name ?? '' })
    return cookies.length > 0 ? createCookieDetails(cookies[0]) : null
  }

  private async remove(
    event: ExtensionEvent,
    details: chrome.cookies.CookieDetails,
  ): Promise<chrome.cookies.CookieDetails | null> {
    const url = this.siteOf(event, details)
    try {
      await this.cookies.remove(url, String(details.name))
    } catch {
      return null
    }
    return details
  }

  private async getAllCookieStores(event: ExtensionEvent): Promise<chrome.cookies.CookieStore[]> {
    const tabIds = Array.from(this.ctx.store.tabs)
      .map((tab) => (tab.isDestroyed() ? undefined : tab.id))
      .filter(Boolean) as number[]
    return [{ id: CookieStoreID.Default, tabIds }]
  }

  private onChanged = (
    event: Electron.Event,
    cookie: Electron.Cookie,
    cause: string,
    removed: boolean,
  ) => {
    const changeInfo: chrome.cookies.CookieChangeInfo = {
      cause: (onChangedCauseTranslation[cause] ?? cause) as CookieChangeCause,
      cookie: createCookieDetails(cookie),
      removed,
    }

    // Chord: to each extension that may see it. The router asks for the permission.
    const { session } = this.ctx
    for (const { id } of (session.extensions || session).getAllExtensions()) {
      if (this.canSee(id, cookie)) this.ctx.router.sendEvent(id, 'cookies.onChanged', changeInfo)
    }
  }
}
