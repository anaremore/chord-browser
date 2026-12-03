// Chord: which extension may see what of a tab, as Chrome's own rule has it (ExtensionTabUtil's scrubbing). New file, not from
// upstream. See CHORD-CHANGES.md in this package.
import type { TabContents } from './common'
import { siteAddress } from './site-access'

type TabDetails = Partial<chrome.tabs.Tab>

// A tab's address is Electron's `getURL()`: the page that's there, as its title is. Never one still to come, also while that loads, nor
// the next one's for a page that crashed. '' before a tab's first page. Electron doesn't say the address of a page to come.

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
    this.icons.set(tab, { icon, site: siteOf(tab.getURL()) })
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
    const site = siteAddress(tab.getURL())
    if (!site) return
    const tabs = this.sites.get(extensionId) ?? new Map<number, string>()
    this.sites.set(extensionId, tabs.set(tab.id, site.origin))
    if (this.watched.has(tab)) return
    this.watched.add(tab)
    const { id } = tab
    const leave = () => this.leave(id, siteAddress(tab.getURL())?.origin)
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

/** A tab as an extension may see it: its page's address, title and icon only if `sees` that address. */
export function tabFor(details: TabDetails, sees: (address: string | undefined) => boolean): TabDetails {
  const { url, title, favIconUrl, ...rest } = details
  return sees(url) ? { ...rest, url, title, favIconUrl } : rest
}

/** What's in a change for an extension: what it may see of the tab, as it is now. Null: nothing, so it isn't told. */
export function changeFor(changed: readonly (keyof chrome.tabs.Tab)[], tab: TabDetails): TabDetails | null {
  const entries = changed.filter((name) => tab[name] !== undefined).map((name) => [name, tab[name]])
  return entries.length > 0 ? Object.fromEntries(entries) : null
}
