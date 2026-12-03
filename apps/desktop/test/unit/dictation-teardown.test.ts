/**
 * How the speech engine's page ends (S21, main/dictation/page.ts), with Electron's parts faked: `ended` comes once, whatever
 * happens and in whatever order, and its process is killed, never crashed. On macOS a view whose page is gone has none
 * (view-page.ts), which the fake view does too.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeContents, FakeView } from './fake-view';

const made = vi.hoisted(() => ({ views: [] as { page: unknown }[], pages: [] as unknown[], loads: true as boolean | Promise<void>, pid: 4242 }));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const { vi: v } = await import('vitest');
  const { FakeView: View } = await import('./fake-view');
  class Port extends Emitter {
    postMessage = v.fn();
    start = v.fn();
    close = v.fn(() => this.emit('close'));
  }
  return {
    MessageChannelMain: class {
      port1 = new Port();
      port2 = new Port();
    },
    WebContentsView: class extends View {
      constructor(options: ConstructorParameters<typeof View>[0]) {
        super(options);
        Object.assign(this.page, { session: options?.webPreferences?.['session'], getOSProcessId: () => made.pid, setWebRTCIPHandlingPolicy: v.fn(), forcefullyCrashRenderer: v.fn() });
        if (!made.loads) this.page.loadURL.mockRejectedValue(new Error('ERR_FAILED'));
        else if (made.loads !== true) this.page.loadURL.mockReturnValue(made.loads);
        made.views.push(this);
        made.pages.push(this.page);
      }
    },
    webContents: { getAllWebContents: () => made.pages },
    session: {},
  };
});

const { startEnginePage } = await import('../../src/main/dictation/page');

const session = Object.assign(new EventEmitter(), {
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
  setDevicePermissionHandler: vi.fn(),
  setSpellCheckerEnabled: vi.fn(),
  webRequest: { onBeforeRequest: vi.fn() },
  protocol: { handle: vi.fn() },
  setProxy: vi.fn(async () => undefined),
  resolveProxy: vi.fn(async () => 'PROXY 127.0.0.1:9'),
  clearStorageData: vi.fn(async () => undefined),
});
const proxies = { exempt: () => session } as never;
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
type Page = FakeContents & { forcefullyCrashRenderer: ReturnType<typeof vi.fn> };

function start() {
  const ended = vi.fn();
  const run = startEnginePage({ app: '/app', model: null, threads: 2, proxies }, vi.fn(), ended);
  return { run, ended, page: () => (made.views.at(-1) as unknown as FakeView).page as Page };
}

let kill: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  made.views.length = 0;
  made.pages.length = 0;
  made.loads = true;
  made.pid = 4242;
  vi.clearAllMocks();
  kill?.mockRestore();
  kill = vi.spyOn(process, 'kill').mockReturnValue(true);
});

describe('the engine page’s end', () => {
  it('told to end: its own process is killed, never crashed, and it has ended once that’s gone and its storage is clear', async () => {
    const t = start();
    await settle();
    t.run.end();
    t.run.end();
    expect(kill.mock.calls).toEqual([[4242, 'SIGKILL']]);
    await settle();
    expect(t.ended).not.toHaveBeenCalled();
    t.page().emit('render-process-gone');
    await settle();
    expect(session.clearStorageData).toHaveBeenCalledTimes(1);
    expect(t.page().close).toHaveBeenCalled();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(t.page().forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('destroyed by someone else, with its view empty from then on: ended, once, and no throw', async () => {
    const t = start();
    await settle();
    t.page().destroy();
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(session.clearStorageData).toHaveBeenCalledTimes(1);
    t.run.end();
    t.page().emit('render-process-gone');
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();
  });

  it('a crash: ended, and nothing is killed', async () => {
    const t = start();
    await settle();
    t.page().emit('render-process-gone');
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();
  });

  it('told to end before its session is ready: no page is ever made', async () => {
    const t = start();
    t.run.end();
    await settle();
    expect(made.views).toHaveLength(0);
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it('a page that won’t load: ended, with its process', async () => {
    made.loads = false;
    const t = start();
    await settle();
    expect(kill).toHaveBeenCalledTimes(1);
    t.page().emit('render-process-gone');
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it.each(['loads', 'fails to'])('told to end while it loads, as it moves to another process, and then it %s: that one is ended too', async (how) => {
    let settled!: { loads(): void; fails(): void };
    made.loads = new Promise<void>((resolve, reject) => (settled = { loads: resolve, fails: () => reject(new Error('ERR_ABORTED')) }));
    const t = start();
    await settle();
    t.run.end();
    // The kill hit the process it was leaving, so nobody says that this page's is gone.
    made.pid = 4343;
    if (how === 'loads') settled.loads();
    else settled.fails();
    await settle();
    expect(kill.mock.calls).toEqual([[4242, 'SIGKILL'], [4343, 'SIGKILL']]);
    expect(t.ended).not.toHaveBeenCalled();
    t.page().emit('render-process-gone');
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it('a crash while it loads, and the load then fails: ended once, and the number it had isn’t killed', async () => {
    let fails!: () => void;
    made.loads = new Promise<void>((_resolve, reject) => (fails = () => reject(new Error('ERR_FAILED'))));
    const t = start();
    await settle();
    // Electron takes a moment to destroy a page that's closed.
    t.page().close.mockImplementation(() => undefined);
    t.page().emit('render-process-gone');
    fails();
    await settle();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();
  });

  // On macOS and Linux `kill(0)` ends every process of Chord's own group, and a number below 0 another's.
  it.each([['none', 0], ['a wrong one', -1], ['main’s own', process.pid]])('a page whose process number is %s: nothing is killed, and it’s closed', async (_what, pid) => {
    made.pid = pid;
    const t = start();
    await settle();
    t.run.end();
    await settle();
    expect(kill).not.toHaveBeenCalled();
    expect(t.page().close).toHaveBeenCalled();
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it('a process that something else shares, or that has gone already, isn’t killed by its number', async () => {
    const shared = start();
    await settle();
    made.pages.push({ isDestroyed: () => false, getOSProcessId: () => 4242 });
    shared.run.end();
    await settle();
    expect(kill).not.toHaveBeenCalled();
    expect(shared.page().close).toHaveBeenCalled();
    expect(shared.ended).toHaveBeenCalledTimes(1);

    made.pages.length = 0;
    const late = start();
    await settle();
    kill.mockImplementation(() => {
      throw new Error('ESRCH');
    });
    late.run.end();
    late.page().emit('render-process-gone');
    await settle();
    expect(late.ended).toHaveBeenCalledTimes(1);
  });

  it('a session that can’t be sealed: ended, and no page', async () => {
    session.setProxy.mockRejectedValueOnce(new Error('no'));
    const t = start();
    await settle();
    expect(made.views).toHaveLength(0);
    expect(t.ended).toHaveBeenCalledTimes(1);
  });
});
