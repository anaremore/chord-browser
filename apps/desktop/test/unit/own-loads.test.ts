import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gateLoads } from '../../src/main/load-gate';
import { blankedOut, dropsUnasked, onlyOwnLoads, unaskedLoad } from '../../src/main/own-loads';
import { fakePage, MAX } from './own-loads.fake';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const A = 'https://site.test/a';
const B = 'https://site.test/b';
const ELSEWHERE = 'https://elsewhere.test/';
/** A page at B, with A before it; its requests paused as an agent's tab's are. */
async function setup({ asks = false, held = true, on = (): boolean => true } = {}) {
  const told: string[] = [];
  let asking = false;
  const page = fakePage({ asks: () => asking, paused: (url) => held && dropsUnasked(page.contents, url) });
  onlyOwnLoads(page.contents, { on, told: (what) => told.push(what) });
  for (const url of [A, B]) {
    void page.contents.loadURL(url);
    await vi.runAllTimersAsync();
  }
  asking = asks;
  page.log.came.length = page.log.sent.length = 0;
  return { page, told };
}
type Page = Awaited<ReturnType<typeof setup>>['page'];

describe('onlyOwnLoads', () => {
  it.each<[string, (p: Page) => void]>([
    ['an address', (p) => p.extension.update(ELSEWHERE)],
    ['its own page', (p) => p.extension.update('chrome-extension://abcdefghijklmnopabcdefghijklmnop/p.html')],
    ['another program’s', (p) => p.extension.update('other-program://x')],
    ['a reload', (p) => p.extension.reload()],
  ])('another extension sends it nowhere: %s', async (_what, send) => {
    const { page, told } = await setup();
    send(page);
    await vi.runAllTimersAsync();
    expect({ at: page.url(), ...page.log, told }).toMatchObject({ at: B, sent: [], came: [], told: ['stayed'] });
    expect(unaskedLoad(page.contents)).toBe(false);
  });

  it('a blank page comes at once, and is left for the one before it, and not left ahead', async () => {
    const { page, told } = await setup();
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(B);
    expect(page.entries()).toEqual([A, B]);
    expect(told).toEqual(['back']);
  });

  it('a page that has given itself another address: back to that one', async () => {
    const { page } = await setup();
    page.page.push('https://site.test/b/2');
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect(page.url()).toBe('https://site.test/b/2');
  });

  it('an address Chromium writes another way than Node, its page asked first: still Chord’s', async () => {
    const { page, told } = await setup({ asks: true });
    void page.contents.loadURL('https://site.test/c');
    await vi.advanceTimersByTimeAsync(14);
    page.contents.emit('did-start-navigation' as never, { url: 'https://site.test/%63', isMainFrame: true, isSameDocument: false } as never);
    expect(unaskedLoad(page.contents)).toBe(false);
    expect(told).toEqual([]);
  });

  it('a move of Chord’s that the page’s own goes before is still Chord’s', async () => {
    const { page, told } = await setup();
    page.contents.navigationHistory.goBack();
    page.page.push('https://site.test/b/2');
    await vi.advanceTimersByTimeAsync(1);
    expect(unaskedLoad(page.contents)).toBe(false);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(A);
    expect(told).toEqual([]);
  });

  it('a full list, which drops its first for the blank page: left all the same (B4 of the first review)', async () => {
    const { page } = await setup();
    for (let i = 0; i < MAX + 3; i++) {
      void page.contents.loadURL(`https://site.test/${i}`);
      await vi.runAllTimersAsync();
    }
    const at = page.url();
    expect(page.entries()).toHaveLength(MAX);
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(at);
  });

  const calls: [string, (c: Page['contents']) => unknown, string][] = [
    ['loadURL', (c) => c.loadURL('https://site.test/c'), 'https://site.test/c'],
    ['loadURL, where it is', (c) => c.loadURL(B), B],
    ['loadURL, an extension’s with no slash', (c) => c.loadURL('chrome-extension://abc'), 'chrome-extension://abc'],
    ['loadURL, blank', (c) => c.loadURL('about:blank'), 'about:blank'],
    ['reload', (c) => c.reload(), B],
    ['reloadIgnoringCache', (c) => c.reloadIgnoringCache(), B],
    ['goBack', (c) => c.navigationHistory.goBack(), A],
    ['goToIndex', (c) => c.navigationHistory.goToIndex(0), A],
    ['goToOffset', (c) => c.navigationHistory.goToOffset(-1), A],
  ];
  for (const asks of [false, true]) {
    it.each(calls)(`Chord’s own come${asks ? ', its page asked first' : ''}: %s`, async (_name, call, url) => {
      const { page, told } = await setup({ asks });
      call(page.contents);
      await vi.runAllTimersAsync();
      expect(page.url()).toBe(url);
      expect(page.log.came).toEqual([`chord ${url}`]);
      expect(told).toEqual([]);
    });
  }

  it('goForward', async () => {
    const { page } = await setup();
    page.contents.navigationHistory.goBack();
    await vi.runAllTimersAsync();
    page.contents.navigationHistory.goForward();
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(B);
  });

  it('the page’s own come', async () => {
    const { page, told } = await setup();
    page.page.link(ELSEWHERE);
    await vi.runAllTimersAsync();
    page.page.reload();
    await vi.runAllTimersAsync();
    expect(page.log.came).toEqual([`page ${ELSEWHERE}`, `page ${ELSEWHERE}`]);
    expect(told).toEqual([]);
  });

  it('a reload where the address has a part: refused, though its request hasn’t (B1 of the second review)', async () => {
    const { page, told } = await setup();
    void page.contents.loadURL(`${B}#part`);
    await vi.runAllTimersAsync();
    page.extension.reload();
    await vi.runAllTimersAsync();
    expect(page.log.sent).toEqual([]);
    expect(told).toEqual(['stayed']);
  });

  it('sent elsewhere before a Back of Chord’s starts: that one’s still Chord’s, for those who act on a start', async () => {
    const { page } = await setup();
    const acted: [string, boolean][] = [];
    page.contents.on('did-start-navigation', (d) => void acted.push([d.url, unaskedLoad(page.contents)]));
    page.contents.navigationHistory.goBack();
    page.extension.update(ELSEWHERE);
    await vi.runAllTimersAsync();
    expect(acted).toEqual([[ELSEWHERE, true], [A, false]]);
    expect(page.url()).toBe(A);
  });

  it('a blank page over a new tab’s first: said as such, and never the tab’s address', async () => {
    const told: string[] = [];
    const page: Page = fakePage({ paused: (url) => dropsUnasked(page.contents, url) });
    onlyOwnLoads(page.contents, { told: (what) => told.push(what) });
    void page.contents.loadURL('about:blank');
    await vi.runAllTimersAsync();
    expect(blankedOut(page.contents)).toBe(false);
    void page.contents.loadURL(A);
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect(told).toEqual(['blank']);
    expect(blankedOut(page.contents)).toBe(true);
    void page.contents.loadURL(A);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(A);
    expect(blankedOut(page.contents)).toBe(false);
  });

  it('a blank page Chord put there stays in the list', async () => {
    const { page } = await setup();
    void page.contents.loadURL('about:blank');
    await vi.runAllTimersAsync();
    void page.contents.loadURL(A);
    await vi.runAllTimersAsync();
    expect(page.entries()).toEqual([A, B, 'about:blank', A]);
  });

  it('the page goes itself where a Back of Chord’s is going: both are asked for', async () => {
    const { page, told } = await setup();
    page.contents.navigationHistory.goBack();
    page.page.push(A);
    await vi.runAllTimersAsync();
    expect(page.log.came).toEqual([`chord ${A}`]);
    expect(told).toEqual([]);
  });

  it.each([
    ['a reload of Chord’s', (p: Page) => p.contents.reload()],
    ['a load of Chord’s', (p: Page) => void p.contents.loadURL('https://site.test/c')],
  ])('%s held up by its page, then cut off: neither the extension’s reload that does it nor one after goes', async (_what, call) => {
    const { page, told } = await setup({ asks: true });
    call(page);
    page.extension.update(ELSEWHERE);
    await vi.runAllTimersAsync();
    page.extension.reload();
    await vi.runAllTimersAsync();
    void page.contents.loadURL('https://site.test/d');
    page.extension.reload();
    await vi.runAllTimersAsync();
    expect(page.log.sent).toEqual([]);
    expect(told).toEqual(['stayed', 'stayed', 'stayed']);
  });

  it('nothing is left unasked for once it’s over', async () => {
    const { page } = await setup({ held: false });
    page.extension.update(`${B}#part`);
    expect(unaskedLoad(page.contents)).toBe(false);
    page.extension.reload();
    expect(unaskedLoad(page.contents)).toBe(true);
    await vi.runAllTimersAsync();
    expect(page.log.came).toEqual([`extension ${B}#part`]);
    expect(unaskedLoad(page.contents)).toBe(false);
  });

  it('with the load gate under it, as every page has (#748): an address for another program is still never loaded, and leaves nothing that a later load is taken for', async () => {
    const told: string[] = [];
    const page: Page = fakePage({ paused: (url) => dropsUnasked(page.contents, url) });
    gateLoads(page.contents);
    onlyOwnLoads(page.contents, { told: (what) => told.push(what) });
    void page.contents.loadURL(B);
    await vi.runAllTimersAsync();
    await expect(page.contents.loadURL('other-program://x')).rejects.toThrow(/isn’t shown in a page/);
    page.log.sent.length = 0;
    // What acts on a start (permissions, Safe Browsing, the tab's error) leaves it: the page stays, so what's known of it does too.
    const left: boolean[] = [];
    page.contents.on('did-start-navigation', () => void left.push(unaskedLoad(page.contents)));
    page.extension.update(ELSEWHERE);
    page.extension.reload();
    await vi.runAllTimersAsync();
    expect({ at: page.url(), sent: page.log.sent, told, left }).toEqual({ at: B, sent: [], told: ['stayed', 'stayed'], left: [true, true] });
    void page.contents.loadURL(A);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(A);
  });

  it('a call that was cut off counts for nothing later (S1 of the second review)', async () => {
    const { page, told } = await setup();
    for (let i = 0; i < 2; i++) {
      page.extension.update('about:blank');
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.runAllTimersAsync();
    page.log.sent.length = told.length = 0;
    page.extension.reload();
    await vi.runAllTimersAsync();
    expect(page.log.sent).toEqual([]);
    expect(told).toEqual(['stayed']);
  });

  it('Chord’s own move to an entry with the same address comes', async () => {
    const { page, told } = await setup();
    page.page.push(A);
    page.page.push(B);
    page.page.push(B);
    page.contents.navigationHistory.goToIndex(0);
    await vi.runAllTimersAsync();
    void page.contents.loadURL(B);
    await vi.runAllTimersAsync();
    void page.contents.loadURL(`${B}?x`);
    await vi.runAllTimersAsync();
    page.page.push(B);
    page.contents.navigationHistory.goToIndex(1);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(B);
    expect(page.log.came.at(-1)).toBe(`chord ${B}`);
    expect(told).toEqual([]);
  });

  it('a frame of the page goes where it likes, whoever sent it, and counts for nothing here', async () => {
    const { page, told } = await setup();
    page.contents.navigationHistory.goBack();
    expect(page.page.frame('https://frame.test/', undefined)).toBe(false);
    expect(page.page.frame('about:blank', undefined)).toBe(false);
    expect(unaskedLoad(page.contents)).toBe(false);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(A);
    page.extension.reload();
    expect(told).toEqual(['stayed']);
  });

  it.each(['update', 'reload'] as const)('a blank page Chord put there stays (Back to safety): %s', async (how) => {
    const { page } = await setup();
    void page.contents.loadURL('about:blank');
    await vi.runAllTimersAsync();
    if (how === 'update') page.extension.update('about:blank');
    else page.extension.reload();
    await vi.runAllTimersAsync();
    expect(page.url()).toBe('about:blank');
  });

  it('while one of Chord’s waits on its page, another address is refused (B1 of the first review)', async () => {
    const { page, told } = await setup({ asks: true });
    void page.contents.loadURL('https://site.test/c');
    page.extension.update(ELSEWHERE);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(B);
    expect(page.log.sent).toEqual([]);
    expect(told).toEqual(['stayed']);
  });

  it('a move within the page leaves nothing open after it (B3 of the first review)', async () => {
    const { page } = await setup();
    void page.contents.loadURL(`${B}#part`);
    await vi.runAllTimersAsync();
    page.extension.update(ELSEWHERE);
    page.extension.reload();
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(`${B}#part`);
    expect(page.log.sent).toEqual([]);
  });

  it('off (DevTools open, or the tab yours): as any page', async () => {
    const { page, told } = await setup({ on: () => false });
    page.extension.update(ELSEWHERE);
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(ELSEWHERE);
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect(page.url()).toBe('about:blank');
    expect(told).toEqual([]);
  });

  it('off as a blank page comes (the tab is yours now, or DevTools opened): left as it is, and the next is an ordinary one', async () => {
    let on = true;
    const { page, told } = await setup({ on: () => on });
    page.contents.on('did-navigate', () => void (on = false));
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect({ at: page.url(), told }).toEqual({ at: 'about:blank', told: ['back'] });
    void page.contents.loadURL('https://site.test/c');
    await vi.runAllTimersAsync();
    expect(page.entries()).toEqual([A, B, 'about:blank', 'https://site.test/c']);
    page.contents.navigationHistory.goBack();
    await vi.runAllTimersAsync();
    expect({ at: page.url(), out: blankedOut(page.contents), told }).toEqual({ at: 'about:blank', out: false, told: ['back'] });
  });

  it('off as the page before a blank one is back: your list isn’t touched', async () => {
    let on = true;
    const { page } = await setup({ on: () => on });
    page.contents.on('did-navigate', (_event, url) => void (on = url === 'about:blank'));
    page.extension.update('about:blank');
    await vi.runAllTimersAsync();
    expect([page.url(), page.entries()]).toEqual([B, [A, B, 'about:blank']]);
  });

  it('a request paused yet when its load was replaced isn’t taken for the one nobody asked for', async () => {
    const { page } = await setup({ held: false });
    page.extension.reload();
    expect(dropsUnasked(page.contents, 'https://site.test/c')).toBe(false);
    expect(dropsUnasked(page.contents, B)).toBe(true);
    expect(dropsUnasked(page.contents, B)).toBe(false);
  });

  it('Chord’s Reload while it’s on the blank page: it goes back all the same (the simulation)', async () => {
    const { page } = await setup();
    page.extension.update('about:blank');
    await vi.advanceTimersByTimeAsync(0);
    page.contents.reload();
    await vi.runAllTimersAsync();
    expect(page.url()).toBe(B);
  });

  it('gone meanwhile: nothing is called', async () => {
    const { page } = await setup();
    page.extension.update('about:blank');
    await vi.advanceTimersByTimeAsync(0);
    page.contents.gone = true;
    await vi.runAllTimersAsync();
    expect(page.url()).toBe('about:blank');
  });
});
