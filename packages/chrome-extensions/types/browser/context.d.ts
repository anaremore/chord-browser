import { EventEmitter } from 'node:events';
import type { PermissionsAPI } from './api/permissions';
import { ExtensionRouter } from './router';
import { ExtensionStore } from './store';
/** Shared context for extensions in a session. */
export interface ExtensionContext {
    emit: (typeof EventEmitter)['prototype']['emit'];
    /** Chord: what each extension may do, and where. */
    permissions: PermissionsAPI;
    router: ExtensionRouter;
    session: Electron.Session;
    store: ExtensionStore;
}
