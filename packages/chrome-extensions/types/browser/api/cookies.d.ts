import { ExtensionContext } from '../context';
export declare class CookiesAPI {
    private ctx;
    private get cookies();
    constructor(ctx: ExtensionContext);
    /**
     * Chord: what an extension asks cookies for, checked: an address, of a site it can reach. Read once, and Electron is asked
     * for that same address: one with none would be every site's. There's one store, and partitioned cookies can't be told
     * apart, so any other store or a partition is refused rather than ignored.
     */
    private siteOf;
    private checkStore;
    /** Chord: whether an extension may see a cookie: by the cookie's own site. */
    private canSee;
    private get;
    private getAll;
    private set;
    private remove;
    private getAllCookieStores;
    private onChanged;
}
