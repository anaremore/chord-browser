/**
 * The microphone's view (S21, main/dictation/microphone.ts), with Electron faked: who may use the microphone, what the view says, and
 * that it's closed. dictation-engine.spec.ts has the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asked } from '../../src/main/dictation/walls';
import type { FakeContents, FakeView } from './fake-view';

const made = vi.hoisted(() => ({ views: [] as unknown[], ports: [] as unknown[], ask: null as unknown, answers: null as unknown, status: 'granted', loads: true as boolean | Promise<void> }));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const { vi: v } = await import('vitest');
  const { FakeView: View } = await import('./fake-view');
  class Port extends Emitter {
    postMessage = v.fn();
    start = v.fn();
    close = v.fn(() => this.emit('close'));
  }
  const session = Object.assign(new Emitter(), {
    setPermissionRequestHandler: (handler: unknown) => void (made.ask = handler),
    setPermissionCheckHandler: v.fn(),
    setDevicePermissionHandler: v.fn(),
    setSpellCheckerEnabled: v.fn(),
    webRequest: { onBeforeRequest: v.fn() },
    protocol: { handle: (_scheme: string, handler: unknown) => void (made.answers = handler) },
    setProxy: v.fn(async () => undefined),
    clearStorageData: v.fn(async () => undefined),
    resolveProxy: v.fn(async () => 'PROXY 127.0.0.1:9'),
  });
  return {
    MessageChannelMain: class {
      port1 = new Port();
      port2 = new Port();
      constructor() {
        made.ports.push(this.port1);
      }
    },
    WebContentsView: class extends View {
      constructor(options: ConstructorParameters<typeof View>[0]) {
        super(options);
        Object.assign(this.page, { setWebRTCIPHandlingPolicy: v.fn() });
        if (!made.loads) this.page.loadURL.mockRejectedValue(new Error('ERR_FAILED'));
        else if (made.loads !== true) this.page.loadURL.mockReturnValue(made.loads);
        made.views.push(this);
      }
    },
    session: { fromPartition: () => session },
    systemPreferences: { getMediaAccessStatus: () => made.status, askForMediaAccess: v.fn(async () => true) },
  };
});

const { microphoneName, mayUseMicrophone, openMicrophone, systemAllows } = await import('../../src/main/dictation/microphone');
const { session, systemPreferences } = await import('electron');

const proxies = { exempt: (create: () => unknown) => create() } as never;
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
type Port = { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; emit(name: string, event?: unknown): void };
const port = () => made.ports.at(-1) as Port;
const page = () => (made.views.at(-1) as FakeView).page as FakeContents;

function open(allows: () => Promise<boolean> = () => Promise.resolve(true)) {
  const said: string[] = [];
  const capture = openMicrophone({ app: '/app', proxies, allows }, { named: (name) => said.push(`named ${name}`), started: () => said.push('started'), samples: (m) => said.push(`samples ${(m as Int16Array).length}`), finished: () => said.push('finished'), failed: (why) => said.push(`failed ${why}`) });
  return { capture, said };
}

beforeEach(() => {
  made.views.length = 0;
  made.ports.length = 0;
  made.loads = true;
  made.status = 'granted';
  vi.mocked(systemPreferences.askForMediaAccess).mockClear();
  vi.mocked(session.fromPartition('').clearStorageData).mockClear();
});

/** What the view asks for when it does as it should. */
const right = (): Asked => ({ contents: page() as never, permission: 'media', mainFrame: true, url: 'chord://dictation/', types: ['audio'] });

describe('who may use the microphone', () => {
  it('the view made for it, for sound alone, once', async () => {
    open();
    await settle();
    expect(mayUseMicrophone(right())).toBe(true);
    expect(mayUseMicrophone(right())).toBe(false);
  });

  it.each<[string, Partial<Asked>]>([
    ['another permission', { permission: 'geolocation' }],
    ['a frame in it', { mainFrame: false }],
    ['another address', { url: 'chord://dictation/other' }],
    ['another page of Chord', { url: 'chord://shell/' }],
    ['a site', { url: 'https://dictation/' }],
    ['the camera', { types: ['video'] }],
    ['the camera too', { types: ['audio', 'video'] }],
    ['nothing named', { types: [] }],
  ])('not %s, and then the view has had its turn', async (_what, wrong) => {
    open();
    await settle();
    expect(mayUseMicrophone({ ...right(), ...wrong })).toBe(false);
    expect(mayUseMicrophone(right())).toBe(false);
  });

  it('not another page, or no page, and the view’s turn is still its own', async () => {
    open();
    await settle();
    expect(mayUseMicrophone({ ...right(), contents: {} as never })).toBe(false);
    expect(mayUseMicrophone({ ...right(), contents: null })).toBe(false);
    expect(mayUseMicrophone(right())).toBe(true);
  });

  it('not one that’s closed, or that hasn’t loaded', async () => {
    const { capture } = open();
    await settle();
    const asked = right();
    capture.close();
    expect(mayUseMicrophone(asked)).toBe(false);
    made.loads = new Promise(() => undefined);
    open();
    await settle();
    expect(mayUseMicrophone(right())).toBe(false);
  });

  it('Electron’s own question goes through that', async () => {
    open();
    await settle();
    const answers: boolean[] = [];
    const ask = made.ask as (contents: unknown, permission: string, callback: (ok: boolean) => void, details: object) => void;
    const details = { isMainFrame: true, requestingUrl: 'chord://dictation/' };
    ask(page(), 'fullscreen', (ok) => answers.push(ok), details);
    for (const wrong of [{ isMainFrame: false }, { requestingUrl: 'https://dictation/' }, { mediaTypes: ['audio', 'video'] }, { mediaTypes: undefined }, {}]) {
      open();
      await settle();
      ask(page(), 'media', (ok) => answers.push(ok), { ...details, mediaTypes: ['audio'], ...wrong });
    }
    expect(answers).toEqual([false, false, false, false, false, true]);
  });
});

describe('its walls', () => {
  it('what it may not ask for has the content policy on it too', async () => {
    open();
    await settle();
    const answers = made.answers as (request: { url: string }) => Promise<Response> | Response;
    const none = await answers({ url: 'chord://dictation/another.js' });
    expect([none.status, none.headers.get('content-security-policy'), none.headers.get('x-content-type-options')]).toEqual([404, "default-src 'none'", 'nosniff']);
  });


  it('are all there before its page loads', async () => {
    open();
    await settle();
    const view = made.views.at(-1) as FakeView;
    const contents = page() as FakeContents & { setWebRTCIPHandlingPolicy: ReturnType<typeof vi.fn> };
    expect(view.options!.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, spellcheck: false, backgroundThrottling: false, preload: expect.stringMatching(/dictation-port\.cjs$/) as unknown });
    expect(contents.setWebRTCIPHandlingPolicy.mock.calls).toEqual([['disable_non_proxied_udp']]);
    expect((contents.setWindowOpenHandler.mock.calls[0]![0] as () => unknown)()).toEqual({ action: 'deny' });
    for (const wall of [contents.setWebRTCIPHandlingPolicy, contents.setWindowOpenHandler]) expect(wall.mock.invocationCallOrder[0]).toBeLessThan(contents.loadURL.mock.invocationCallOrder[0]!);
    for (const going of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      const event = { preventDefault: vi.fn() };
      contents.emit(going, event);
      expect(event.preventDefault, going).toHaveBeenCalled();
    }
  });
});

it.each([
  ['Default - MacBook Pro Microphone (Built-in)', 'MacBook Pro Microphone'],
  ['Microphone (Yeti Nano) (046d:0ab7)', 'Microphone (Yeti Nano)'],
  ['Communications - Headset (My Headphones)', 'Headset (My Headphones)'],
  // Another language's word for it stays: it's a name all the same.
  ['Standard - Mikrofon (USB)', 'Standard - Mikrofon (USB)'],
  ['Default', ''],
  ['', ''],
  [' \n\u202e ', ''],
  ['One\u202e\nTwo\u0000  Three', 'One Two Three'],
  ['𠮷'.repeat(70), `${'𠮷'.repeat(60)}…`],
  // Only the word for the default one, with what came after it gone.
  ['Default - ', ''],
  ['Communications -', ''],
  // Marks and joiners with no letter of their own go, and a pile of marks on one letter is cut to two.
  ['\u0301\u0301Mic', 'Mic'],
  ['Default - \u0301Mic', 'Mic'],
  ['\u200d\u200c', ''],
  [`M${'\u0336'.repeat(40)}ic`, 'M\u0336\u0336ic'],
  // The cut never takes a letter from its mark, or an emoji from the ones it's joined to.
  [`${'a'.repeat(59)}e\u0301xyz`, `${'a'.repeat(59)}e\u0301…`],
  // Joiners make one letter of as many as you like: no more than twice a name's length is kept, in whole letters, and one too long goes.
  ['\u{1f469}\u200d\u{1f469}\u200d\u{1f467}'.repeat(61), `${'\u{1f469}\u200d\u{1f469}\u200d\u{1f467}'.repeat(15)}…`],
  [`a${'\u200d'.repeat(10_000)}`, 'a'],
  [`${'\u{1f469}\u200d'.repeat(1000)}\u{1f469}`, ''],
  [`Mic${'\u200d\u200c'.repeat(500)}phone`, 'Mic\u200dphone'],
  // A joiner at either end joins nothing.
  ['Default\u200c', ''],
  ['Mic\u200d (Built-in)', 'Mic'],
])('a microphone that says it’s %j is called %j', (label, name) => expect(microphoneName(label)).toBe(name));

describe('what the view says', () => {
  it.each<[unknown, string]>([
    ['open', 'started'],
    [{ named: 'Default - Yeti Nano (046d:0ab7)' }, 'named Yeti Nano'],
    [{ named: 5 }, 'failed gone'],
    [new Int16Array(1600), 'samples 1600'],
    ['finished', 'finished'],
    ['refused', 'failed refused'],
    ['missing', 'failed missing'],
    ['gone', 'failed gone'],
    ['something else', 'failed gone'],
    [{ samples: 1 }, 'failed gone'],
    [new Float32Array(4), 'failed gone'],
    [null, 'failed gone'],
  ])('%j: %s', async (data, heard) => {
    const { said } = open();
    await settle();
    port().emit('message', { data });
    expect(said).toEqual([heard]);
  });

  it.each<[string, () => void]>([
    ['it crashes', () => void page().emit('render-process-gone')],
    ['it’s destroyed', () => page().destroy()],
    ['its port closes', () => port().emit('close')],
  ])('%s: gone', async (_what, go) => {
    const { said } = open();
    await settle();
    go();
    expect(said[0]).toBe('failed gone');
  });

  it('it won’t load: gone', async () => {
    made.loads = false;
    const { said } = open();
    await settle();
    expect(said).toEqual(['failed gone']);
  });

  it('done is asked of it once it’s open', async () => {
    const { capture } = open();
    await settle();
    capture.finish();
    expect(port().postMessage.mock.calls).toEqual([['finish']]);
  });
});

describe('closed', () => {
  it('the view and the port, at once; nothing it says after counts, and closing again does nothing', async () => {
    const { capture, said } = open();
    await settle();
    capture.close();
    capture.close();
    capture.finish();
    expect([port().close.mock.calls.length, page().close.mock.calls.length, port().postMessage.mock.calls.length]).toEqual([1, 1, 0]);
    expect(session.fromPartition('').clearStorageData).toHaveBeenCalledTimes(1);
    port().emit('message', { data: new Int16Array(1600) });
    page().emit('render-process-gone');
    expect(said).toEqual([]);
  });

  it.each([true, false])('while the system asks you: a late answer (%s) makes no view, and says nothing', async (late) => {
    let yes!: (ok: boolean) => void;
    const { capture, said } = open(() => new Promise((resolve) => (yes = resolve)));
    await settle();
    capture.close();
    yes(late);
    await settle();
    expect([made.views.length, said]).toEqual([0, []]);
  });

  it('while its session is sealed: no view', async () => {
    let sealed!: () => void;
    vi.mocked(session.fromPartition('').setProxy).mockReturnValueOnce(new Promise((resolve) => (sealed = () => resolve(undefined))));
    const { capture, said } = open();
    await settle();
    expect(sealed).toBeTypeOf('function');
    capture.close();
    sealed();
    await settle();
    expect([made.views.length, said]).toEqual([0, []]);
  });

  it('while its page loads: it gets no port and no turn', async () => {
    let loaded!: () => void;
    made.loads = new Promise((resolve) => (loaded = resolve));
    const { capture } = open();
    await settle();
    const asked = right();
    capture.close();
    loaded();
    await settle();
    expect(page().postMessage).not.toHaveBeenCalled();
    expect(page().close).toHaveBeenCalledTimes(1);
    expect(mayUseMicrophone(asked)).toBe(false);
  });

  it('the system says no: refused, and no view', async () => {
    const { said } = open(() => Promise.resolve(false));
    await settle();
    expect([made.views.length, said]).toEqual([0, ['failed refused']]);
  });
});

describe('the system’s say', () => {
  it.each([
    ['darwin', 'granted', true, 0],
    ['darwin', 'not-determined', true, 1],
    ['darwin', 'denied', false, 0],
    ['darwin', 'restricted', false, 0],
    ['win32', 'granted', true, 0],
    ['win32', 'unknown', true, 0],
    ['win32', 'denied', false, 0],
    ['linux', 'denied', true, 0],
  ] as const)('%s, %s: %s', async (platform, status, allowed, asks) => {
    made.status = status;
    expect(await systemAllows(platform)).toBe(allowed);
    expect(systemPreferences.askForMediaAccess).toHaveBeenCalledTimes(asks);
  });
});
