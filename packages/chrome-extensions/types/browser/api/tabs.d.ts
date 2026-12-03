import { ExtensionContext } from '../context';
export declare class TabsAPI {
    private ctx;
    static TAB_ID_NONE: number;
    static WINDOW_ID_NONE: number;
    static WINDOW_ID_CURRENT: number;
    private icons;
    constructor(ctx: ExtensionContext);
    private observeTab;
    private createTabDetails;
    /** Chord: every extension's, whole. What goes to one goes through `seenBy`. */
    private getTabDetails;
    private seenBy;
    private get;
    private getAllInWindow;
    private getCurrent;
    private create;
    private insertCSS;
    private query;
    private reload;
    private update;
    private remove;
    private goForward;
    private goBack;
    onCreated(tabId: number): void;
    onUpdated(tabId: number): void;
    onRemoved(tabId: number): void;
    onActivated(tabId: number): void;
}
