import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { extensionPageLog, notePageAction, notePopupPage, PAGE_LOG_ENV, PAGE_LOG_PREFIX, pageLogOn, setPageLog, shownAddress } from '../../src/main/extensions/page-log';
import { extensionPageLines } from '../e2e/extension-page-lines';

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
    notePageAction('click', 'abc', () => {
      throw new Error('made while off');
    });
    setPageLog(log);
    try {
      notePageAction('openPopup', 'abc', () => EXT);
      notePageAction('click', 'abc');
    } finally {
      setPageLog(null);
    }
    notePageAction('click', 'abc');
    expect(lines).toEqual([`${PAGE_LOG_PREFIX} 10:00:00.005 openPopup abc ${EXT}`, `${PAGE_LOG_PREFIX} 10:00:00.010 click abc`]);
  });

  it("never writes a web page's address, before or after an extension's, nor an extension address's query or hash", () => {
    const { lines, log } = setUp();
    const page = new Contents(6);
    log.watch(page);
    const before = 'https://site.example/account?token=SECRET';
    const after = 'https://search.example/?q=PRIVATE#frag';
    page.emit('did-start-navigation', { url: before, isMainFrame: true });
    page.url = before;
    page.emit('did-finish-load');
    page.emit('did-start-navigation', { url: `${EXT}?id=HIDDEN#part`, isMainFrame: true });
    page.url = EXT;
    page.emit('did-finish-load');
    page.emit('did-start-navigation', { url: after, isMainFrame: true });
    page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', after, true);
    page.url = after;
    page.emit('did-finish-load');
    const all = lines.join('\n');
    for (const secret of ['site.example', 'SECRET', 'search.example', 'PRIVATE', 'frag', 'HIDDEN', 'part']) expect(all).not.toContain(secret);
    expect(lines.filter((l) => l.includes('(web page)'))).toHaveLength(5);
    expect(lines.filter((l) => l.endsWith(EXT))).toHaveLength(2);
  });

  it.each([
    ['', '(nothing)'],
    ['https://a.example/x?y=1', '(web page)'],
    [`${EXT}?a=1`, EXT],
    [`${EXT}#h`, EXT],
    [`blob:${EXT}`, `blob:${EXT}`],
  ])('shownAddress(%s) is %s', (url, shown) => {
    expect(shownAddress(url)).toBe(shown);
  });

  it("writes a popup's page from its view's making, even one that never navigates", () => {
    const { lines, log } = setUp();
    const page = new Contents(11);
    log.watch(page);
    page.emit('did-start-loading');
    setPageLog(log);
    try {
      notePopupPage(11, 'abc');
    } finally {
      setPageLog(null);
    }
    page.emit('destroyed');
    expect(lines.map((l) => l.slice(PAGE_LOG_PREFIX.length + 14))).toEqual(['#11 popup view made for abc', '#11 webview did-start-loading', '#11 webview destroyed']);
  });

  it("goes on when a page can't say its type or address (destroyed under it)", () => {
    const { lines, log } = setUp();
    const page = new Contents(12);
    page.getType = () => {
      throw new Error('destroyed');
    };
    log.watch(page);
    page.getURL = () => {
      throw new Error('destroyed');
    };
    page.emit('did-start-loading');
    page.emit('did-finish-load');
    page.emit('did-start-navigation', { url: EXT, isMainFrame: true });
    expect(lines.map((l) => l.slice(PAGE_LOG_PREFIX.length + 14))).toEqual([
      '#12 unknown did-start-loading',
      '#12 unknown did-finish-load (nothing)',
      `#12 unknown did-start-navigation ${EXT}`,
    ]);
  });
});

describe('extensionPageLines', () => {
  it('joins a line split across chunks, and keeps only extension page lines', () => {
    const a = `other\n${PAGE_LOG_PREFIX} 10:00:00.005 #1 web`;
    const first = extensionPageLines('', a);
    expect(first.lines).toEqual([]);
    const second = extensionPageLines(first.partial, `view did-start-loading\n[chord] something else\n${PAGE_LOG_PREFIX} 10:00:00.010 click x\n`);
    expect(second.lines).toEqual([`${PAGE_LOG_PREFIX} 10:00:00.005 #1 webview did-start-loading`, `${PAGE_LOG_PREFIX} 10:00:00.010 click x`]);
    expect(second.partial).toBe('');
  });

  it("holds only the end of a long line with no newline", () => {
    expect(extensionPageLines('', 'x'.repeat(5000)).partial).toHaveLength(2000);
  });
});
