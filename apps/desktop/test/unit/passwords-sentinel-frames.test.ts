/**
 * The passwords sentinel (preload/passwords.ts) where the session's frame preloads load in every frame (#922): it acts
 * in a tab's top frame, and in an agent's tab's frames (main's answer, frame-gate.ts), never in a frame of yours. And in
 * the top frame, its look into frames never asks a frame for its document unless that frame's load was heard here.
 * A stand-in page: just what the sentinel reads.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const main = vi.hoisted(() => ({ agentTab: false, asked: [] as string[], invoked: [] as string[] }));
vi.mock('electron', () => ({
  contextBridge: { exposeInIsolatedWorld: () => undefined },
  ipcRenderer: {
    sendSync: (channel: string) => (main.asked.push(channel), channel === 'chord:agent-tab' && main.agentTab),
    invoke: async (channel: string) => (main.invoked.push(channel), null),
    on: () => undefined,
    send: () => undefined,
  },
  webFrame: { setIsolatedWorldInfo: () => undefined, executeJavaScriptInIsolatedWorld: async () => undefined },
}));

type Listener = (event: { target: unknown; isTrusted: boolean }) => void;
const ORIGIN = 'https://example.com';
const globals = globalThis as unknown as Record<string, unknown>;

/** A frame element: how many times its document was asked for, and what it is. */
function frameEl(doc: () => unknown) {
  const el = {
    tagName: 'IFRAME',
    reads: 0,
    hasAttribute: () => false,
    get contentDocument() {
      el.reads++;
      return doc();
    },
  };
  return el;
}

/** A document of the page's origin, with a password field or not, and its frames. */
function doc(frames: object[] = [], password = false, url = `${ORIGIN}/`) {
  const listeners = new Map<string, Listener[]>();
  const d = {
    URL: url,
    readyState: 'loading',
    activeElement: null,
    defaultView: { addEventListener: () => undefined },
    querySelector: (selector: string) => (selector === 'input[type=password]' && password ? {} : null),
    querySelectorAll: () => frames,
    addEventListener: (type: string, fn: Listener) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    fire: (type: string, event: { target: unknown; isTrusted: boolean } = { target: null, isTrusted: true }) => listeners.get(type)?.forEach((fn) => fn(event)),
    listeners,
  };
  return d;
}

/** The sentinel loaded in a frame of a page: `top` says whether it's the top frame. */
async function sentinel(where: 'top' | 'frame', document = doc()) {
  const added: string[] = [];
  let observed = 0;
  globals['location'] = { protocol: 'https:', origin: ORIGIN };
  globals['document'] = document;
  globals['MutationObserver'] = class {
    observe() {
      observed++;
    }
  };
  globals['addEventListener'] = (type: string) => void added.push(type);
  globals['removeEventListener'] = () => undefined;
  globals['top'] = where === 'top' ? globalThis : {};
  await import('../../src/preload/passwords');
  return { added, observed: () => observed, document };
}

afterEach(() => {
  // Main's answer, kept for the document's other preloads (frame-gate.ts): each row is a document of its own.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('chord.agentTabPage')];
  for (const k of ['location', 'document', 'MutationObserver', 'addEventListener', 'removeEventListener', 'top']) delete globals[k];
  main.agentTab = false;
  main.asked = [];
  main.invoked = [];
  vi.resetModules();
});

describe('where the sentinel acts', () => {
  it.each<[string, 'top' | 'frame', boolean, boolean, string[]]>([
    ['a tab’s top frame, without asking main', 'top', false, true, []],
    ['a frame of a page of yours: nothing', 'frame', false, false, ['chord:agent-tab']],
    ['a frame of an agent’s tab, as main says', 'frame', true, true, ['chord:agent-tab']],
  ])('%s', async (_what, where, agentTab, acts, asked) => {
    main.agentTab = agentTab;
    const { added, observed, document } = await sentinel(where);
    expect({ listens: added.includes('focusin'), watches: observed() > 0, loads: document.listeners.has('DOMContentLoaded'), asked: main.asked }).toEqual({ listens: acts, watches: acts, loads: acts, asked });
  });
});

describe('its look into the top frame’s frames', () => {
  it('a frame whose load it never heard (another site’s, or one before it started): its document never asked for', async () => {
    const other = frameEl(() => null);
    const { document } = await sentinel('top', doc([other]));
    document.fire('DOMContentLoaded');
    expect(other.reads).toBe(0);
  });

  it('a same-origin frame it heard load, with a sign-in: found, and the sentinel wakes', async () => {
    const inner = doc([], true);
    const own = frameEl(() => inner);
    const { document } = await sentinel('top', doc([own]));
    document.fire('load', { target: own, isTrusted: true });
    await Promise.resolve();
    expect(main.invoked).toEqual(['passwords:agent']);
  });

  it('one that has since gone to another site (no document now): left alone', async () => {
    let now: unknown = doc([], true);
    const moved = frameEl(() => now);
    const { document } = await sentinel('top', doc([moved]));
    // Heard as it loaded with nothing to find; then it's another site's.
    (now as { querySelector: unknown }).querySelector = () => null;
    document.fire('load', { target: moved, isTrusted: true });
    now = null;
    document.fire('DOMContentLoaded');
    await Promise.resolve();
    expect(main.invoked).toEqual([]);
  });

  it('a load the page dispatched itself (untrusted): never counted', async () => {
    const own = frameEl(() => doc([], true));
    const { document } = await sentinel('top', doc([own]));
    document.fire('load', { target: own, isTrusted: false });
    document.fire('DOMContentLoaded');
    await Promise.resolve();
    expect([main.invoked, own.reads]).toEqual([[], 0]);
  });
});
