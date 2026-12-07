import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { extensionPageLog, notePageAction, PAGE_LOG_ENV, PAGE_LOG_PREFIX, pageLogOn, setPageLog } from '../../src/main/extensions/page-log';

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html';

/** A WebContents' events, and its address as the test sets it. */
class Contents extends EventEmitter {
  url = '';
  constructor(
    readonly id: number,
    private readonly type = 'webview',
  ) {
    super();
  }
  getType = () => this.type;
  getURL = () => this.url;
}

function setUp() {
  const lines: string[] = [];
  let t = Date.UTC(2026, 11, 7, 10, 0, 0, 0);
  const log = extensionPageLog(
    (line) => lines.push(line),
    () => (t += 5),
  );
  return { lines, log };
}

describe('pageLogOn', () => {
  it.each([
    [{ [PAGE_LOG_ENV]: '1' }, false, true],
    [{ [PAGE_LOG_ENV]: '1' }, true, false],
    [{ [PAGE_LOG_ENV]: '0' }, false, false],
    [{}, false, false],
  ])('%o, packaged %s: %s', (env, packaged, on) => {
    expect(pageLogOn(env, packaged)).toBe(on);
  });
});

describe('extensionPageLog', () => {
  it("writes an extension page's loading, with the events before its address came, each timed", () => {
    const { lines, log } = setUp();
    const page = new Contents(7);
    log.watch(page);
    page.emit('did-start-loading');
    page.emit('did-start-navigation', { url: EXT, isMainFrame: true });
    page.url = EXT;
    page.emit('did-finish-load');
    page.emit('destroyed');
    expect(lines).toEqual([
      `${PAGE_LOG_PREFIX} 10:00:00.005 #7 webview did-start-loading`,
      `${PAGE_LOG_PREFIX} 10:00:00.010 #7 webview did-start-navigation ${EXT}`,
      `${PAGE_LOG_PREFIX} 10:00:00.015 #7 webview did-finish-load ${EXT}`,
      `${PAGE_LOG_PREFIX} 10:00:00.020 #7 webview destroyed`,
    ]);
  });

  it("writes nothing for a page that never shows an extension's", () => {
    const { lines, log } = setUp();
    const page = new Contents(3, 'window');
    log.watch(page);
    page.emit('did-start-loading');
    page.emit('did-start-navigation', { url: 'https://example.com/', isMainFrame: true });
    page.url = 'https://example.com/';
    page.emit('did-finish-load');
    page.emit('destroyed');
    expect(lines).toEqual([]);
  });

  it("writes a failed load, a gone renderer and a page that's still loading at its end", () => {
    const { lines, log } = setUp();
    const page = new Contents(9, 'backgroundPage');
    log.watch(page);
    page.emit('did-start-loading');
    page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', EXT, true);
    page.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://frame.example/', false);
    page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    expect(lines.map((l) => l.slice(PAGE_LOG_PREFIX.length + 14))).toEqual([
      '#9 backgroundPage did-start-loading',
      `#9 backgroundPage did-fail-load -3 ERR_ABORTED ${EXT}`,
      '#9 backgroundPage render-process-gone crashed (exit 11)',
    ]);
  });

  it("takes a frame's navigation for nothing, and Electron's older arguments too", () => {
    const { lines, log } = setUp();
    const page = new Contents(4);
    log.watch(page);
    page.emit('did-start-navigation', { url: EXT, isMainFrame: false });
    expect(lines).toEqual([]);
    page.emit('did-start-navigation', undefined, EXT, false, true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`did-start-navigation ${EXT}`);
  });

  it('keeps only the last few events from before the address', () => {
    const { lines, log } = setUp();
    const page = new Contents(5);
    log.watch(page);
    for (let i = 0; i < 20; i++) page.emit('did-start-loading');
    page.emit('did-start-navigation', { url: EXT, isMainFrame: true });
    expect(lines).toHaveLength(9);
  });

  it("writes what Chord did for an extension, and nothing while it's off", () => {
    const { lines, log } = setUp();
    notePageAction('click', 'abc');
    setPageLog(log);
    try {
      notePageAction('openPopup', 'abc', EXT);
      notePageAction('click', 'abc');
    } finally {
      setPageLog(null);
    }
    notePageAction('click', 'abc');
    expect(lines).toEqual([`${PAGE_LOG_PREFIX} 10:00:00.005 openPopup abc ${EXT}`, `${PAGE_LOG_PREFIX} 10:00:00.010 click abc`]);
  });
});
