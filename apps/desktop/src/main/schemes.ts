/**
 * `chord://` as a scheme Chromium knows. On its own, for the speech engine's check (dictation/check-main.ts) as well as the
 * browser: a module both load goes in `out/main/chunks`, where protocol.ts wouldn't find Chord's pages beside itself.
 */
import { protocol } from 'electron';
import { CHORD_SCHEME } from './urls';

/** Must run before `ready`. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: CHORD_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  ]);
}
