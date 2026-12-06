/**
 * The card over a page that asks something (#240): it gets that page's question and sends your answer. It sees no tabs,
 * history or settings.
 */
import type { PageDialogApi } from '@chord/ipc';
import { contextBridge } from 'electron';
import { invoke, subscribe, systemApi } from './bridge';

const api: PageDialogApi = {
  system: systemApi,
  dialog: {
    state: () => invoke('dialog:state'),
    onState: (listener) => subscribe('dialog:state', listener),
    drawn: (id) => invoke('dialog:drawn', { id }),
    answer: (id, { ok, text, stop }) => invoke('dialog:answer', { id, ok, text, stop }),
    appLink: (id, open) => invoke('dialog:appLink', { id, open }),
  },
};

contextBridge.exposeInMainWorld('chord', Object.freeze(api));
