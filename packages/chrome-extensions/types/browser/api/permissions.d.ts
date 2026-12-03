import { ExtensionContext } from '../context';
/**
 * This is a very basic implementation of the permissions API. Likely
 * more work will be needed to integrate with the native permissions.
 */
export declare class PermissionsAPI {
    private ctx;
    private permissionMap;
    constructor(ctx: Omit<ExtensionContext, 'permissions'>);
    private processExtension;
    /** Chord: whether an extension has an API permission: its manifest's, or an optional one it was given. */
    has(extensionId: string, permission: chrome.runtime.ManifestPermissions): boolean;
    /**
     * Chord: whether an extension may reach a site: by its host permissions, its manifest's or optional ones it was given.
     * Not by where its content scripts run, as in Chrome.
     */
    canReach(extensionId: string, url: URL | null): boolean;
    private contains;
    private getAll;
    private remove;
    private request;
}
