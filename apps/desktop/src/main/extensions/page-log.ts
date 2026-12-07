/**
 * What happened to each extension page and popup, for CI's E2E runs only (#968): on macOS arm64 runners one
 * sometimes never loads, and the test says only that its wait timed out. Behind CHORD_E2E_EXTENSION_PAGE_LOG, which
 * playwright.config.ts sets on CI, and never in a packaged build: each line goes to stderr, and the E2E harness
 * (test/e2e/main-errors.ts) prints a failed test's lines beside its failure. With the flag off, nothing is watched and
 * nothing is written.
 */
import { isExtensionAddress } from './opened-by';

/** Each line starts with this, so the harness can pick them out of main's stderr. */
export const PAGE_LOG_PREFIX = '[chord] extension page:';

/** The flag the E2E harness sets on CI. */
export const PAGE_LOG_ENV = 'CHORD_E2E_EXTENSION_PAGE_LOG';

/** Only in a test build, with the flag set. */
export const pageLogOn = (env: Record<string, string | undefined>, packaged: boolean): boolean => !packaged && env[PAGE_LOG_ENV] === '1';

/** A page's events, before it's known to be an extension's: kept, and written once it is (did-start-loading comes before its address). */
const EARLY = 8;

/** The part of a WebContents the log uses. */
export interface WatchedContents {
  id: number;
  getType(): string;
  getURL(): string;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface PageLog {
  /** From web-contents-created: its events are written once it shows an extension's page. */
  watch(contents: WatchedContents): void;
  /** What Chord did for an extension: a click on its button, or its popup opened. */
  action(what: string, extensionId: string, detail?: string): void;
}

const time = (ms: number): string => new Date(ms).toISOString().slice(11, 23);

/** A log that writes each line with `write`; `now` is the clock (a test's own). */
export function extensionPageLog(write: (line: string) => void, now: () => number = Date.now): PageLog {
  const line = (rest: string) => `${PAGE_LOG_PREFIX} ${time(now())} ${rest}`;
  return {
    action(what, extensionId, detail) {
      write(line(`${what} ${extensionId}${detail ? ` ${detail}` : ''}`));
    },
    watch(contents) {
      let type: string;
      try {
        type = contents.getType();
      } catch {
        type = 'unknown';
      }
      const id = `#${contents.id} ${type}`;
      let known = false;
      let early: string[] = [];
      const urlOf = () => {
        try {
          return contents.getURL();
        } catch {
          return '';
        }
      };
      const note = (event: string, url = urlOf()) => {
        const text = line(`${id} ${event}`);
        if (!known && isExtensionAddress(url)) {
          known = true;
          for (const before of early) write(before);
          early = [];
        }
        if (known) write(text);
        else early = [...early, text].slice(-EARLY);
      };
      const on = <A extends unknown[]>(event: string, listener: (...args: A) => void) => contents.on(event, listener as unknown as (...args: unknown[]) => void);
      on('did-start-loading', () => note('did-start-loading'));
      on('did-start-navigation', (details: { url?: string; isMainFrame?: boolean } | undefined, url?: string, _inPlace?: boolean, isMainFrame?: boolean) => {
        const to = details?.url ?? url ?? '';
        if ((details?.isMainFrame ?? isMainFrame) === false) return;
        note(`did-start-navigation ${to}`, to);
      });
      on('did-fail-load', (_event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => {
        if (isMainFrame === false) return;
        note(`did-fail-load ${code} ${description} ${url}`, url);
      });
      on('did-finish-load', () => note(`did-finish-load ${urlOf()}`));
      on('render-process-gone', (_event: unknown, details: { reason?: string; exitCode?: number } | undefined) =>
        note(`render-process-gone ${details?.reason ?? '?'} (exit ${details?.exitCode ?? '?'})`),
      );
      on('destroyed', () => {
        if (known) write(line(`${id} destroyed`));
        early = [];
      });
    },
  };
}

let log: PageLog | null = null;

/** Turned on once, at launch, when the flag is set (index.ts). */
export function setPageLog(next: PageLog | null): void {
  log = next;
}

/** Noted only while the log is on; otherwise nothing. */
export function notePageAction(what: string, extensionId: string, detail?: string): void {
  log?.action(what, extensionId, detail);
}
