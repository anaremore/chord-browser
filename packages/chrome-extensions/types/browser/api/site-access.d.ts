/** An address a site can have, read once, as Chromium reads it; null for anything else. What's asked of Electron is this. */
export declare function siteAddress(address: unknown): URL | null;
/**
 * Whether an extension's host permissions (match patterns) cover a site. Websites only (http and https), by the address's
 * own parts, never its text; a pattern's path counts for nothing, as in Chrome, and its port only if it has one.
 */
export declare function hasHostAccess(hostPermissions: readonly string[], url: URL | null): boolean;
/**
 * The address a cookie counts as (Chromium's `CookieOriginToURL`): its domain without the leading dot, over https if it's a
 * Secure one. So a cookie for all of `a.test` needs access to `a.test` itself, not to one of its subdomains. Null for one
 * with no domain.
 */
export declare function cookieAddress(cookie: {
    domain?: string;
    secure?: boolean;
}): URL | null;
