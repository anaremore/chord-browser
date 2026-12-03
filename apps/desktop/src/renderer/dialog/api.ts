import type { PageDialogApi } from '@chord/ipc';

/** Exposed by the card's preload (src/preload/dialog.ts). */
export const api = (window as unknown as { chord: PageDialogApi }).chord;
