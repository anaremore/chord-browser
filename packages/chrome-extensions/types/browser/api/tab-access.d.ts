import type { TabContents } from './common';
type TabDetails = Partial<chrome.tabs.Tab>;
/**
 * A tab's page as it is now, and one asked for that hasn't come yet. Its title and icon are of the first: Electron's
 * `getURL()` is the second while that loads, so it alone doesn't say whose they are.
 */
export declare function tabAddresses(tab: TabContents): {
    url: string;
    pendingUrl?: string;
};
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
/** A tab as an extension may see it: its page's address, title and icon only if `sees` that address, and a pending one by itself. */
export declare function tabFor(details: TabDetails, sees: (address: string | undefined) => boolean): TabDetails;
/** What's in a change for an extension: what it may see of the tab, as it is now. Null: nothing, so it isn't told. */
export declare function changeFor(changed: readonly (keyof chrome.tabs.Tab)[], tab: TabDetails): TabDetails | null;
export {};
