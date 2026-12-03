/** Only what's shown in a page is loaded in one (load-gate.ts, #712): anything else would open another program in the page's name. */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { kindOf } from '../../src/main/address-kind';
import { gateLoads, handedOver } from '../../src/main/load-gate';

const app = vi.hoisted(() => ({ on: null as null | ((name: string, heard: (event: unknown, contents: unknown) => void) => void) }));
vi.mock('electron', () => ({ app: { on: (name: string, heard: never) => app.on!(name, heard) } }));
const { hardenAllWebContents } = await import('../../src/main/security');

const session = (...kinds: string[]) => ({ protocol: { isProtocolHandled: (kind: string) => kinds.includes(kind) } }) as never;

describe('an address handed to another program', () => {
  it.each<[string, boolean]>([
    ['https://example.com/a', false],
    ['HTTP://example.com', false],
    ['file:///home/me/a.html', false],
    ['about:blank', false],
    ['data:text/html,hi', false],
    ['blob:https://example.com/1', false],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html', false],
    ['chrome://gpu', false],
    ['view-source:https://example.com', false],
    ['View-Source:https://example.com', false],
    // Not readable: it fails by itself, and nothing is asked.
    ['', false],
    ['example.com', false],
    ['zoommtg://zoom.us/join?confno=1', true],
    ['mailto:a@example.com', true],
    ['  MAILTO:a@example.com', true],
    ['ma\tilto:a@example.com', true],
    ['shell:startup', true],
    ['javascript:alert(1)', true],
    ['chord://shell/index.html', true],
    ['view-source:mailto:a@example.com', true],
    ['view-source:view-source:https://example.com', true],
    ['view-source:', true],
    ['x:y', true],
    // Addresses in Chromium, which takes these kinds' rest as it is, and none by Node's `URL` (#749 r1, Opus's B1).
    ['steam://user@', true],
    ['steam://a<b', true],
    ['STEAM://[x', true],
    ['\u0000\u001f steam://[x', true],
    ['st\neam://[x', true],
    ['android://a b/c', true],
    ['drivefs:[', true],
    ['view-source:steam://[x', true],
    ['view-source: mailto:a', true],
    // A page’s that can’t be read: it loads, and shows its error.
    ['https://', false],
    ['https://[x', false],
    ['view-source:https://[x', false],
  ])('%j: %s', (url, over) => {
    expect(handedOver(url, session(), 'linux')).toBe(over);
  });

  it.each<[string, NodeJS.Platform, boolean]>([
    ['C:\\page.html', 'win32', false],
    ['c:/page.html', 'win32', false],
    ['view-source:C:\\page.html', 'win32', false],
    ['C:\\page.html', 'linux', true],
    ['C:\\page.html', 'darwin', true],
    ['cc:\\page.html', 'win32', true],
  ])('%j on %s, a file’s there: %s', (url, platform, over) => {
    expect(handedOver(url, session(), platform)).toBe(over);
  });

  it('Chord’s own, where it’s registered (its own pages’ session), isn’t', () => {
    expect(handedOver('chord://shell/index.html', session('chord'))).toBe(false);
    expect(handedOver('zoommtg:x', session('chord'))).toBe(true);
  });
});

it('a page loads the one kind as it’s given, and refuses the other as a load that failed', async () => {
  const loadURL = vi.fn(async () => undefined);
  const contents = { session: session(), loadURL };
  gateLoads(contents as never);
  const load = contents.loadURL as unknown as (url: string, options?: object) => Promise<void>;
  await load('https://example.com', { userAgent: 'x' });
  expect(loadURL.mock.calls).toEqual([['https://example.com', { userAgent: 'x' }]]);
  await expect(load('mailto:a@example.com')).rejects.toThrow(/mailto:/);
  await expect(load('STEAM://[x')).rejects.toThrow(/steam:/);
  expect(loadURL).toHaveBeenCalledOnce();
});

it('a refusal nobody listens to is no error of Chord’s, as with Electron’s own promise', async () => {
  const unheard = vi.fn();
  process.on('unhandledRejection', unheard);
  const contents = { session: session(), loadURL: vi.fn(async () => undefined) };
  gateLoads(contents as never);
  void (contents.loadURL as unknown as (url: string) => Promise<void>)('mailto:a@example.com');
  await new Promise((done) => setTimeout(done, 10));
  process.off('unhandledRejection', unheard);
  expect(unheard).not.toHaveBeenCalled();
});

it('every page there is has the gate, from when it’s made', async () => {
  const made = new Map<string, (event: unknown, contents: unknown) => void>();
  app.on = (name, heard) => void made.set(name, heard);
  hardenAllWebContents();
  const loadURL = vi.fn(async () => undefined);
  const contents = Object.assign(new EventEmitter(), { session: session(), loadURL });
  made.get('web-contents-created')!({}, contents);
  await expect((contents.loadURL as unknown as (url: string) => Promise<void>)('mailto:a@example.com')).rejects.toThrow();
  expect(loadURL).not.toHaveBeenCalled();
});

it.each<[string, { name: string; rest: string } | null]>([
  ['https://example.com/a', { name: 'https', rest: '//example.com/a' }],
  ['  \u0001MailTo:a\t@b \n', { name: 'mailto', rest: 'a@b' }],
  ['a+b.c-1:', { name: 'a+b.c-1', rest: '' }],
  ['1a:x', null],
  ['é:x', null],
  [':x', null],
  ['example.com', null],
])('the kind of %j', (address, kind) => {
  expect(kindOf(address)).toEqual(kind);
});

// A pattern at the end took a second for 50,000, and minutes for this (Opus on #754).
it('a long run of spaces inside is read as quickly as anything else', () => {
  const rest = `text/html,a${' '.repeat(2_000_000)}b`;
  expect(kindOf(` data:${rest} `)).toEqual({ name: 'data', rest });
  expect(handedOver(`data:${rest}`, session())).toBe(false);
  expect(kindOf(' '.repeat(2_000_000))).toBeNull();
});
