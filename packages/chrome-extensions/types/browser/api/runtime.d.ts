import { EventEmitter } from 'node:events';
import { ExtensionContext } from '../context';
export declare class RuntimeAPI extends EventEmitter {
    private ctx;
    private hosts;
    constructor(ctx: ExtensionContext);
    dispatchInstalled(extensionId: string, details: chrome.runtime.InstalledDetails): Promise<boolean>;
    hasNativeHost(extensionId: string): boolean;
    private connectNative;
    private disconnectNative;
    private sendNativeMessage;
    private openOptionsPage;
}
