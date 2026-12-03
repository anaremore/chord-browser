import type { TabContents } from './common';
type TabDetails = Partial<chrome.tabs.Tab>;
/**
 * Each tab's icon, with the site it's from. Electron tells of a page's icons only when they aren't the last ones it told of, so
 * one is kept over the pages of its site; and it tells nothing of a page that failed to load, where the last site's is still set.
 */
export declare class TabIcons {
    private icons;
    set(tab: TabContents, icon: string | undefined): void;
    /** The icon of the page at `address` in this tab, if it's that site's. */
    of(tab: TabContents, address: string): string | undefined;
}
/** The tabs each extension with `activeTab` was clicked on (its button, its menu item): whose address it may see, until the tab leaves that site. */
export declare class ClickedTabs {
    private sites;
    private watched;
    add(extensionId: string, tab: TabContents): void;
    /** Gone for every extension whose click was on another site than the tab's now. */
    private leave;
    forget(extensionId: string): void;
    has(extensionId: string, tabId: number | undefined, site: URL | null): boolean;
}
/** A tab as an extension may see it: its page's address, title and icon only if `sees` that address. */
export declare function tabFor(details: TabDetails, sees: (address: string | undefined) => boolean): TabDetails;
/** What's in a change for an extension: what it may see of the tab, as it is now. Null: nothing, so it isn't told. */
export declare function changeFor(changed: readonly (keyof chrome.tabs.Tab)[], tab: TabDetails): TabDetails | null;
export {};
