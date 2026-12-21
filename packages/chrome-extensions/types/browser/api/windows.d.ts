import { ExtensionContext } from '../context';
export declare class WindowsAPI {
    private ctx;
    static WINDOW_ID_NONE: number;
    static WINDOW_ID_CURRENT: number;
    constructor(ctx: ExtensionContext);
    /** Chord (#858): the store forgets a window with no tabs, and has it again with the next one. It's the same one, watched already. */
    private watched;
    private observeWindow;
    /** Chord: a window's tabs, each as an extension may see it. */
    private tabsFor;
    private createWindowDetails;
    private getWindowDetails;
    /** Chord: a window as an extension asked for it: its tabs only with `populate`, as in Chrome. */
    private windowFor;
    private getWindowFromId;
    private get;
    private getCurrent;
    private getLastFocused;
    private getAll;
    private create;
    private update;
    private remove;
    onCreated(windowId: number): void;
    onRemoved(windowId: number): void;
    onFocusChanged(windowId: number): void;
    onBoundsChanged(windowId: number): void;
}
