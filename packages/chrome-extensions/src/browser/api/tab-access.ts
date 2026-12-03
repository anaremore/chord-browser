// Chord: which extension may see what of a tab, as Chrome's own rule has it (ExtensionTabUtil's scrubbing). New file, not from
// upstream. See CHORD-CHANGES.md in this package.
import type { TabContents } from './common'
import { siteAddress } from './site-access'

type TabDetails = Partial<chrome.tabs.Tab>

/** The address of the page that's there; '' before the first, and for a crashed one, which has no frame to ask (it throws). */
function framesAddress(tab: TabContents): string {
  try {
    return tab.mainFrame?.url ?? ''
  } catch {
    return ''
  }
}

/**
 * A tab's page as it is now, and one asked for that hasn't come yet. Its title and icon are of the first: Electron's
 * `getURL()` is the second while that loads, so it alone doesn't say whose they are.
 */
export function tabAddresses(tab: TabContents): { url: string; pendingUrl?: string } {
  const shown = tab.getURL()
  const loading = tab.isLoadingMainFrame()
  // With none to ask and nothing on its way, what's shown is what's there: a crashed page's, or one stopped before it came.
  const page = framesAddress(tab) || (loading ? '' : shown)
  // A page's source is shown by the page's own address, and is nobody's site.
  const url = shown === `view-source:${page}` ? shown : page
  return shown && shown !== url && loading ? { url, pendingUrl: shown } : { url }
}

/** Whose a page is, for what it leaves behind: its scheme and host. Node's `origin` is 'null' for an extension's. */
const siteOf = (address: string): string | undefined => {
  try {
    const { protocol, host } = new URL(address)
    return `${protocol}//${host}`
  } catch {
    return undefined
  }
}

/**
 * Each tab's icon, with the site it's from. Electron tells of a page's icons only when they aren't the last ones it told of, so
 * one is kept over the pages of its site; and it tells nothing of a page that failed to load, where the last site's is still set.
 */
export class TabIcons {
  private icons = new WeakMap<TabContents, { icon: string | undefined; site: string | undefined }>()

  set(tab: TabContents, icon: string | undefined) {
    this.icons.set(tab, { icon, site: siteOf(tabAddresses(tab).url) })
  }

  /** The icon of the page at `address` in this tab, if it's that site's. */
  of(tab: TabContents, address: string): string | undefined {
    const from = this.icons.get(tab)
    return from?.site !== undefined && from.site === siteOf(address) ? from.icon : undefined
  }
}

/** The tabs each extension with `activeTab` was clicked on (its button, its menu item): whose address it may see, until the tab leaves that site. */
export class ClickedTabs {
  private sites = new Map</* extensionId */ string, Map</* tabId */ number, /* origin */ string>>()
  private watched = new WeakSet<TabContents>()

  add(extensionId: string, tab: TabContents) {
    const site = siteAddress(tabAddresses(tab).url)
    if (!site) return
    const tabs = this.sites.get(extensionId) ?? new Map<number, string>()
    this.sites.set(extensionId, tabs.set(tab.id, site.origin))
    if (this.watched.has(tab)) return
    this.watched.add(tab)
    const { id } = tab
    const leave = () => this.leave(id, siteAddress(tabAddresses(tab).url)?.origin)
    tab.on('did-navigate', leave)
    // A load that failed shows another address with no `did-navigate`. One that was stopped leaves the page, and its site.
    tab.on('did-fail-load', leave)
    tab.once('destroyed', () => this.leave(id))
  }

  /** Gone for every extension whose click was on another site than the tab's now. */
  private leave(tabId: number, origin?: string) {
    for (const tabs of this.sites.values()) if (tabs.get(tabId) !== origin) tabs.delete(tabId)
  }

  forget(extensionId: string) {
    this.sites.delete(extensionId)
  }

  has(extensionId: string, tabId: number | undefined, site: URL | null) {
    return tabId !== undefined && site !== null && this.sites.get(extensionId)?.get(tabId) === site.origin
  }
}

/** A tab as an extension may see it: its page's address, title and icon only if `sees` that address, and a pending one by itself. */
export function tabFor(details: TabDetails, sees: (address: string | undefined) => boolean): TabDetails {
  const { url, title, favIconUrl, pendingUrl, ...rest } = details
  return {
    ...rest,
    ...(sees(url) ? { url, title, favIconUrl } : {}),
    ...(pendingUrl !== undefined && sees(pendingUrl) ? { pendingUrl } : {}),
  }
}

/** What's in a change for an extension: what it may see of the tab, as it is now. Null: nothing, so it isn't told. */
export function changeFor(changed: readonly (keyof chrome.tabs.Tab)[], tab: TabDetails): TabDetails | null {
  const entries = changed.filter((name) => tab[name] !== undefined).map((name) => [name, tab[name]])
  return entries.length > 0 ? Object.fromEntries(entries) : null
}
