import { ExtensionContext } from '../context';
import { ResizeType } from './common';
interface ActivateDetails {
    extensionId: string;
    tabId: number;
    anchorRect: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
}
export declare class BrowserActionAPI {
    private ctx;
    private actionMap;
    private popup?;
    private queuedUpdate;
    constructor(ctx: ExtensionContext);
    private setupSession;
    /**
     * Chord: the action's current icon for a tab (or its default) at a size, as
     * the app's buttons show it. Undefined when there's none.
     */
    getIcon(extensionId: string, tabId: string | number | null | undefined, imageSize: number, resizeType?: ResizeType): Electron.NativeImage | undefined;
    private getAction;
    removeActions(extensionId: string): void;
    private getPopupUrl;
    processExtension(extension: Electron.Extension): void;
    getState(): {
        activeTabId: number | undefined;
        actions: {
            color?: string;
            text?: string;
            title?: string;
            popup?: string;
            iconModified?: number;
            id: string;
            tabs: {
                [key: string]: any;
            };
        }[];
    };
    /** Chord: `yours`: you clicked it, rather than the extension opening its own popup. */
    activateClick(details: ActivateDetails, yours?: boolean): void;
    private openPopup;
    private onUpdate;
}
export {};
