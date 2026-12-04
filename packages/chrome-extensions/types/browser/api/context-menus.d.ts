import { ExtensionContext } from '../context';
export declare class ContextMenusAPI {
    private ctx;
    private menus;
    constructor(ctx: ExtensionContext);
    /** Chord: asked as a menu is built, and as an item's clicked: one can be open as the permission's taken back. */
    private isAllowed;
    private addContextItem;
    private buildMenuItem;
    private buildMenuItemsFromTemplate;
    buildMenuItemsForParams(webContents: Electron.WebContents, params: Electron.ContextMenuParams): Electron.MenuItem[];
    private buildMenuItemsForExtension;
    private create;
    private remove;
    private removeAll;
    private onClicked;
}
