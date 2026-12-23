import { ExtensionContext } from '../context';
import { type ManifestPermission } from '../router';
import { type TabContents } from './common';
/**
 * This is a very basic implementation of the permissions API. Likely
 * more work will be needed to integrate with the native permissions.
 */
export declare class PermissionsAPI {
    private ctx;
    private permissionMap;
    private clicked;
    constructor(ctx: Omit<ExtensionContext, 'permissions'>);
    private processExtension;
    private changedCallbacks;
    /**
     * Chord (#732): told as what an extension has is read again. What it set is kept as it's loaded again in one go (`router.keepThrough`), so an API that
     * keeps something set with a permission drops it here, once that's gone.
     */
    onChanged(callback: (extensionId: string) => void): void;
    /** Chord: whether an extension has an API permission: its manifest's, or an optional one it was given. */
    has(extensionId: string, permission: ManifestPermission): boolean;
    /**
     * Chord: whether an extension may reach a site: by its host permissions, its manifest's or optional ones it was given.
     * Not by where its content scripts run, as in Chrome.
     */
    canReach(extensionId: string, url: URL | null): boolean;
    /**
     * Chord: a tab as an extension may see it. Its address, title and icon are for one with `tabs`, with access to that site, or
     * whose own page it is, and for one with `activeTab` that was clicked there. The rest is every extension's.
     */
    tabFor(extensionId: string, tab: Partial<chrome.tabs.Tab>): chrome.tabs.Tab;
    /** Chord: you clicked an extension's button, or its menu item, with this tab in front. Only `activeTab` makes anything of it. */
    clickedOn(extensionId: string, tab: TabContents): void;
    private contains;
    private getAll;
    private remove;
    private request;
}
