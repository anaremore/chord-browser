/**
 * Dictation's two pages of its own (S21, main/dictation/walls.ts), the speech engine's and the microphone's: hands main's port to the
 * page, once, and nothing else.
 */
import { ipcRenderer } from 'electron';

/** The page itself: preload is compiled without the DOM's types. */
const page = globalThis as unknown as { location: { origin: string }; postMessage(message: string, origin: string, ports: readonly unknown[]): void };

ipcRenderer.once('port', (event) => page.postMessage('port', page.location.origin, event.ports));
