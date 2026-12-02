import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { closeBinding, closeHold, closeUntil, PAGE_LACKS, printAsks, printBinding, printEvent, printHold, printUntil, WORKER_READS_ONLY } from '../../src/main/agents/agent-scripts';

/**
 * A dedicated worker's scope, as far as the lock needs one: its own built-ins (a vm context's), a `fetch` that records
 * what it was asked to send, and an XHR that records the method of each send. The lock runs first, as the hold runs it
 * before the worker's code (agents/pickers.ts); then the "worker's code" (each row) tampers, and tries to send.
 */
function workerScope() {
  const sent: string[] = [];
  const context = createContext({ sent, Request });
  runInContext(
    `self = globalThis;
     self.fetch = function fetch(request) { sent.push('fetch ' + request.method); return Promise.resolve('ok'); };
     self.XMLHttpRequest = class XMLHttpRequest {
       open(method, url) { if (url === 'bad') throw new Error('bad'); this.m = method; }
       send() { sent.push('xhr ' + this.m); }
     };`,
    context,
  );
  expect(runInContext(WORKER_READS_ONLY, context)).toBe(true);
  return { sent, run: (code: string) => runInContext(`(async () => { ${code} })()`, context) as Promise<unknown> };
}

describe('a dedicated worker in an agent’s tab reads, never sends (round 4 of #112)', () => {
  it('reads go; sends are refused, by fetch and by XHR', async () => {
    const w = workerScope();
    await w.run(`await fetch('https://a.test/x'); await fetch('https://a.test/x', { method: 'HEAD' });`);
    await expect(w.run(`await fetch('https://a.test/x', { method: 'POST', body: 'x' });`)).rejects.toThrow('A worker can’t send data');
    await expect(w.run(`const x = new XMLHttpRequest(); x.open('POST', 'https://a.test/x'); x.send('x');`)).rejects.toThrow('A worker can’t send data');
    await w.run(`const x = new XMLHttpRequest(); x.open('get', 'https://a.test/x'); x.send();`);
    expect(w.sent).toEqual(['fetch GET', 'fetch HEAD', 'xhr GET']);
  });

  // Each way round it a review found: the worker's own code replaces a built-in, then tries to send.
  it.each([
    ['Set.prototype.has', `Set.prototype.has = () => true;`],
    ['WeakMap.prototype.get and set', `WeakMap.prototype.get = () => 'GET'; WeakMap.prototype.set = function () { return this; };`],
    ['String.prototype.toUpperCase', `String.prototype.toUpperCase = () => 'GET';`],
    ['Function.prototype.call and apply', `Function.prototype.call = function () { return 'GET'; }; Function.prototype.apply = function () { return 'GET'; };`],
    ['Reflect.apply', `Reflect.apply = () => 'GET';`],
    ['Request’s method getter', `Object.defineProperty(Request.prototype, 'method', { get: () => 'GET', configurable: true });`],
    ['the array iterator', `Array.prototype[Symbol.iterator] = function* () { yield 'GET'; };`],
    ['an init whose method changes', `globalThis.__init = { get method() { return (globalThis.__n = (globalThis.__n || 0) + 1) === 1 ? 'GET' : 'POST'; } };`],
  ])('%s replaced: still no send', async (_what, tamper) => {
    const w = workerScope();
    await w.run(tamper);
    const init = `globalThis.__init || { method: 'POST', body: 'x' }`;
    await w.run(`try { await fetch('https://a.test/x', ${init}); } catch {}`);
    await w.run(`try { const x = new XMLHttpRequest(); x.open('POST', 'https://a.test/x'); x.send('x'); } catch {}`);
    expect(w.sent.filter((s) => !s.endsWith('GET') && !s.endsWith('HEAD'))).toEqual([]);
  });

  it('XHR: open(POST), then an open(GET) that throws, then send: the POST is still refused', async () => {
    const w = workerScope();
    await expect(w.run(`const x = new XMLHttpRequest(); x.open('POST', 'https://a.test/x'); try { x.open('GET', 'bad'); } catch {} x.send('x');`)).rejects.toThrow('A worker can’t send data');
    expect(w.sent).toEqual([]);
  });

  // XHR's here; fetch's is checked in a real worker (agents.spec): a vm's global doesn't keep a property fixed as a
  // worker's global does.
  it('can’t be put back: XHR’s open and send are fixed', async () => {
    const w = workerScope();
    await w.run(`try { Object.defineProperty(XMLHttpRequest.prototype, 'send', { value: () => 1 }); } catch {} try { XMLHttpRequest.prototype.open = function () {}; } catch {}`);
    await expect(w.run(`const x = new XMLHttpRequest(); x.open('PUT', 'https://a.test/x'); x.send('x');`)).rejects.toThrow('A worker can’t send data');
    expect(w.sent).toEqual([]);
  });
});

describe('what an agent’s tab never has, in any document (round 4 of #112)', () => {
  it('no shared workers, deferred sends or service workers', () => {
    class Navigator {}
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => ({}), configurable: true });
    const context = createContext({ Navigator, navigator: new Navigator() });
    runInContext(`self = globalThis; self.SharedWorker = class {}; self.fetchLater = () => 1;`, context);
    expect(runInContext(PAGE_LACKS, context)).toBe(true);
    expect(runInContext(`[typeof SharedWorker, typeof fetchLater, 'serviceWorker' in navigator].join('/')`, context)).toBe('undefined/undefined/false');
  });
});

const TOKEN = '0123456789abcdef0123456789abcdef';

/**
 * #338: a frame of a tab of yours, as the lease's scripts see one. Its page's world (a vm context): an EventTarget
 * window with its own print (recording `this`), and a Document whose execCommand records. Its hold's world: another vm
 * context with that same window's addEventListener, and the tab's binding (recording what it's told). `hold`: whether
 * the hold's world has its listener at all (a frame the lease never reached has none), and its deadline.
 */
function yourFrame(o: { hold?: 'on' | 'over' | 'none'; pagePrint?: boolean; frozenPrint?: boolean; clobbered?: boolean; before?: string; refused?: number; worldBefore?: string } = {}) {
  const calls: string[] = [];
  /** How many times adding the hold's listener throws first. */
  const refusals = { left: o.refused ?? 0 };
  const page = createContext({ calls, EventTarget, Event, CustomEvent, pagePrint: Boolean(o.pagePrint), frozenPrint: Boolean(o.frozenPrint) });
  runInContext(
    String.raw`
      self = new EventTarget();
      self.addEventListener('beforeprint', () => calls.push('beforeprint'));
      self.addEventListener('afterprint', () => calls.push('afterprint'));
      if (frozenPrint) Object.defineProperty(self, 'print', { value: function print() { calls.push('frozen print'); }, writable: false, configurable: false });
      else self.print = pagePrint ? function print() { calls.push('page print ' + (this === self)); } : function print() { calls.push('native print ' + (this === self)); };
      self.Document = function Document() {};
      self.Document.prototype.execCommand = function execCommand(name) { calls.push('exec ' + name); return true; };
      // A document's window, as Document.prototype.defaultView reads it (none: a document with no window).
      Object.defineProperty(self.Document.prototype, 'defaultView', { get() { return this.view; }, configurable: true });
      self.CustomEvent = CustomEvent;
      self.Event = Event;
      doc = new self.Document();
      doc.view = self;`,
    page,
  );
  // What the page did before the lease's scripts came (its own patches).
  if (o.before) runInContext(o.before, page);
  const win = runInContext('self', page) as EventTarget;
  // The hold's world: its window's EventTarget.prototype.addEventListener reaches the page's window.
  const listen = (type: string, listener: (event: Event) => void, capture: boolean) => {
    if (refusals.left > 0) {
      refusals.left--;
      throw new Error('not now');
    }
    win.addEventListener(type, listener, capture);
  };
  // Its window's addEventListener (which a named element can stand in for), and EventTarget's own.
  const world = createContext({ addEventListener: listen, EventTarget: { prototype: { addEventListener: listen } }, Date });
  runInContext(`self = globalThis; self['${printBinding(TOKEN)}'] = (what) => calls.push('said ' + what);`, world);
  // The page's named elements, as every world's window shows them: <div id="__chordPrintHold">, <iframe
  // name="__chordPrintUntil">, <form name="addEventListener"> (Neon's B1, round 2 of #346).
  // What the hold's world held before the hold came (by name: never the hold's own).
  if (o.worldBefore) runInContext(o.worldBefore, world);
  if (o.clobbered) runInContext(`self.__chordPrintHold = { tagName: 'DIV' }; self.__chordPrintUntil = { name: 'frame' }; self.addEventListener = { tagName: 'FORM' };`, world);
  (world as { calls?: string[] }).calls = calls;
  runInContext(`calls = globalThis.calls;`, world);
  if ((o.hold ?? 'on') !== 'none') {
    if (refusals.left > 0) expect(() => runInContext(printHold(TOKEN), world)).toThrow();
    expect(runInContext(printHold(TOKEN), world)).toBe(true);
    runInContext(printUntil(TOKEN, o.hold === 'over' ? 0 : Date.now() + 60_000), world);
  }
  expect(runInContext(printAsks(TOKEN), page)).toBe(true);
  return { calls, run: (code: string) => runInContext(code, page) as unknown, world: (code: string) => runInContext(code, world) as unknown };
}

describe('a page’s print in a tab of yours, held in its own frame while the assistant acts (#338)', () => {
  it('held (the lease’s deadline ahead): no print; beforeprint and afterprint, as a print would; said through the tab’s binding; execCommand answers false', () => {
    const f = yourFrame();
    expect(f.run(`self.print(); doc.execCommand('PRINT')`)).toBe(false);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint', 'said print', 'beforeprint', 'afterprint']);
  });

  it('the lease over (its deadline gone): the page’s print, as itself, and execCommand as ever: nothing changes (Fable’s B1)', () => {
    const f = yourFrame({ hold: 'over' });
    f.run(`self.print(); doc.execCommand('print'); doc.execCommand('copy');`);
    expect(f.calls).toEqual(['native print true', 'exec print', 'exec copy']);
  });

  it('a frame the lease never reached (no hold in its world): prints as ever', () => {
    const f = yourFrame({ hold: 'none' });
    f.run(`self.print();`);
    expect(f.calls).toEqual(['native print true']);
  });

  it('the deadline moved on and back: held, then not', () => {
    const f = yourFrame({ hold: 'over' });
    f.world(printUntil(TOKEN, Date.now() + 60_000));
    f.run(`self.print();`);
    f.world(printUntil(TOKEN, 0));
    f.run(`self.print();`);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint', 'native print true']);
  });

  it('a print the page set before the lease is the one called, as itself', () => {
    const f = yourFrame({ hold: 'over', pagePrint: true });
    f.run(`self.print();`);
    expect(f.calls).toEqual(['page print true']);
  });

  it('a page that froze its own print first: execCommand is still held (Neon’s SF4)', () => {
    const f = yourFrame({ frozenPrint: true });
    expect(f.run(`doc.execCommand('print')`)).toBe(false);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
  });

  it('installed again (another lease): print and execCommand left as they are, and one hold in the world (Argon’s B2)', () => {
    const f = yourFrame();
    const before = f.run(`[self.print, doc.execCommand]`) as unknown[];
    expect(f.run(printAsks(TOKEN))).toBe(true);
    expect(f.world(printHold(TOKEN))).toBe(true);
    expect(f.run(`[self.print, doc.execCommand]`)).toEqual(before);
    f.run(`self.print();`);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
  });

  it('another event than the tab’s own: nothing held, nothing said', () => {
    const f = yourFrame();
    expect(f.run(`self.dispatchEvent(new CustomEvent('chord:print-asked', { cancelable: true }))`)).toBe(true);
    expect(f.run(`self.dispatchEvent(new CustomEvent('${printEvent('fedcba9876543210fedcba9876543210')}', { cancelable: true }))`)).toBe(true);
    expect(f.calls).toEqual([]);
  });

  it('another frame’s execCommand, called on this frame’s document: asks this frame’s hold (the document’s window), held and said (Neon’s B1 on #346)', () => {
    // The other frame: one the lease never reached, or one removed (its hold's world gone): no hold of its own.
    const gone = yourFrame({ hold: 'none' });
    const top = yourFrame();
    const exec = gone.run('self.Document.prototype.execCommand') as (this: unknown, name: string) => unknown;
    expect(exec.call(top.run('doc'), 'print')).toBe(false);
    expect(top.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
    expect(gone.calls).toEqual([]);
  });

  it('a document with no window: execCommand of print held (nothing to ask), never run', () => {
    const f = yourFrame();
    f.run('doc.view = null;');
    expect(f.run(`doc.execCommand('print')`)).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('the page’s named elements on the window (an id, an iframe’s name) never read as the hold installed, its deadline, or its addEventListener: held and said (Neon’s B1, round 2 of #346)', () => {
    const f = yourFrame({ clobbered: true });
    f.run(`self.print();`);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
  });

  it.each([
    ['ahead', 'over', 'native print true'],
    ['over', 'on', 'said print'],
  ])('a deadline by name in the hold’s own world (%s) is no deadline: the hold reads only its own, by symbol (#359, Opus’s nit 1)', (_, hold, first) => {
    // The installed flag by name, before the hold installs (Neon's nit C on #366); the deadline by name after it.
    const f = yourFrame({ hold: hold as 'on' | 'over', worldBefore: `self.__chordPrintHold = true;` });
    f.world(`self.__chordPrintUntil = ${hold === 'over' ? 'Date.now() + 60000' : '0'};`);
    f.run(`self.print();`);
    expect(f.calls[0]).toBe(first);
  });

  it('a hold whose listener couldn’t be added isn’t marked installed: the next lease’s adds it (Neon’s B1, round 2 of #346)', () => {
    const f = yourFrame({ refused: 1 });
    f.run(`self.print();`);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
  });

  it('a page whose dispatchEvent throws (patched before the lease): held, with no beforeprint or afterprint (Opus’s N2, round 2 of #346)', () => {
    // The page's EventTarget.prototype.dispatchEvent as the stub reads it (the vm's EventTarget is the host's: shadowed).
    const f = yourFrame({ before: `EventTarget = { prototype: { dispatchEvent() { throw new Error('no'); } } };` });
    expect(f.run(`self.print(); doc.execCommand('print')`)).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('a page whose print getter throws: print left as it is, and execCommand still held (Neon’s N1, round 2 of #346)', () => {
    const f = yourFrame({
      before: `delete self.print; Object.setPrototypeOf(self, Object.create(Object.getPrototypeOf(self), { print: { get() { throw new Error('no'); }, configurable: true } }));`,
    });
    expect(f.run(`doc.execCommand('print')`)).toBe(false);
    expect(f.calls).toEqual(['said print', 'beforeprint', 'afterprint']);
  });

  it('only a token main made is baked in', () => {
    expect(() => printAsks('x"; alert(1); "')).toThrow();
    expect(() => printHold('NOT-HEX')).toThrow();
  });
});

/**
 * #624: the top frame's close hold, in its own world. A beforeunload set off inside the page's own script (its close(),
 * or a navigation with no `navigate` event of its own in that script) is cancelled and said; one dispatched from an empty
 * stack (microtasks run between listeners: a navigation the browser runs) isn't. The microtask queue is run by hand.
 */
describe('a page’s own close in a tab of yours, held while the assistant acts (#624)', () => {
  function topFrame(o: { until?: 'ahead' | 'over'; navigation?: boolean; subframe?: boolean; member?: boolean } = {}) {
    const listeners = new Map<object, Map<string, ((e: unknown) => void)[]>>();
    const said: string[] = [];
    const queue: (() => void)[] = [];
    const flush = () => {
      while (queue.length) queue.shift()!();
    };
    /** The page's next task (setTimeout 0). */
    const timers: (() => void)[] = [];
    const navigation = o.navigation === false ? undefined : { transition: null as unknown };
    const world = createContext({
      Date,
      navigation,
      queueMicrotask: (f: () => void) => void queue.push(f),
      setTimeout: (f: () => void) => void timers.push(f),
      EventTarget: {
        prototype: {
          addEventListener(this: object, type: string, fn: (e: unknown) => void) {
            const of = listeners.get(this) ?? new Map<string, ((e: unknown) => void)[]>();
            of.set(type, [...(of.get(type) ?? []), fn]);
            listeners.set(this, of);
          },
        },
      },
    });
    runInContext(`self = globalThis; self['${closeBinding(TOKEN)}'] = (what) => said(what);`, Object.assign(world, { said: (w: string) => said.push(w) }));
    // The top frame is its own top; a frame of the page's process (#634 r2) has another.
    runInContext(o.subframe ? 'self.top = {};' : 'self.top = self;', world);
    const self = runInContext('self', world) as object;
    /** Each listener; between them, microtasks run only when dispatched from an empty stack. */
    const dispatch = (at: object | undefined, type: string, event: object, emptyStack: boolean) => {
      for (const fn of listeners.get(at as object)?.get(type) ?? []) {
        fn(event);
        if (emptyStack) flush();
      }
    };
    const f = {
      said,
      install: () => runInContext(closeHold(TOKEN), world) as boolean,
      until: (u: number, lease = 'aaaaaaaa', member = Boolean(o.member)) => runInContext(closeUntil(TOKEN, lease, u, member), world),
      /** Your own click (trusted, or a page's forged one), in the task it runs in; `nextTask` ends that task. */
      click: (trusted = true) => dispatch(self, 'click', { isTrusted: trusted }, false),
      nextTask: () => {
        while (timers.length) timers.shift()!();
      },
      /** The page's own script ends: its microtasks run. */
      scriptEnds: flush,
      navigate: (o2: { sameDocument?: boolean; download?: boolean; emptyStack?: boolean; untrusted?: boolean; after?: (e: { defaultPrevented: boolean }) => void } = {}) => {
        const e = { isTrusted: !o2.untrusted, destination: { sameDocument: Boolean(o2.sameDocument) }, downloadRequest: o2.download ? 'x.bin' : null, defaultPrevented: false };
        dispatch(navigation, 'navigate', e, Boolean(o2.emptyStack));
        o2.after?.(e);
      },
      intercepted: () => navigation && (navigation.transition = {}),
      /** A beforeunload: in the page's own script (its close(), its location change), or from an empty stack. Cancelled? */
      unload: (emptyStack = false, untrusted = false) => {
        const e = { isTrusted: !untrusted, cancelled: false, returnValue: '', preventDefault() { this.cancelled = true; } };
        dispatch(self, 'beforeunload', e, emptyStack);
        return e.cancelled && e.returnValue !== '';
      },
      count: () => listeners.get(self)?.get('beforeunload')?.length ?? 0,
    };
    expect(f.install()).toBe(true);
    if ((o.until ?? 'ahead') === 'ahead') f.until(Date.now() + 60_000);
    return f;
  }

  it('its own close (in its script: from a click, a timer, a promise): cancelled, the page stays, said through the tab’s binding', () => {
    const f = topFrame();
    expect(f.unload()).toBe(true);
    expect(f.said).toEqual(['close']);
  });

  it('the deadline over (the action’s tail past, or the lease ended): it closes, nothing said', () => {
    const f = topFrame({ until: 'over' });
    expect(f.unload()).toBe(false);
    const g = topFrame();
    g.until(0);
    expect(g.unload()).toBe(false);
    expect([...f.said, ...g.said]).toEqual([]);
  });

  it('#635 (#664 r1, Opus’s S): a window of the group closed by your own click in that task goes; a task later, or a forged click, it’s held; the tab’s own never goes for a click', () => {
    const member = topFrame({ member: true });
    member.click();
    expect(member.unload(), 'its Close').toBe(false);
    member.nextTask();
    expect(member.unload(), 'a task after your click').toBe(true);
    member.click(false);
    expect(member.unload(), 'a forged click').toBe(true);
    // The tab's own hold: the assistant's click there is a trusted click too.
    const tab = topFrame();
    tab.click();
    expect(tab.unload()).toBe(true);
  });

  it('#664 r1, S3: one page, a lease’s tab and another’s window: held by the tab’s entry for any click; by a member’s only while no click of yours', () => {
    const f = topFrame({ until: 'over' });
    f.until(Date.now() + 60_000, 'aaaaaaaa', true);
    f.until(Date.now() + 60_000, 'bbbbbbbb', false);
    f.click();
    expect(f.unload(), 'the tab entry holds').toBe(true);
    f.until(0, 'bbbbbbbb');
    f.click();
    expect(f.unload(), 'only the member entry: yours goes').toBe(false);
    f.nextTask();
    expect(f.unload(), 'a task later: held').toBe(true);
  });

  it('#635, S2: two leases on one page (one’s tab, another’s window of its group): one ending never ends the other’s hold', () => {
    const f = topFrame({ until: 'over' });
    f.until(Date.now() + 60_000, 'aaaaaaaa');
    f.until(Date.now() + 60_000, 'bbbbbbbb');
    // Lease X ends (its entry to 0): Y still acts.
    f.until(0, 'aaaaaaaa');
    expect(f.unload()).toBe(true);
    // Y ends too: it closes.
    f.until(0, 'bbbbbbbb');
    expect(f.unload()).toBe(false);
    expect(f.said).toEqual(['close']);
  });

  it('dispatched from an empty stack (Chord’s load, back or reload; the page’s form submit, meta refresh, history.back()): goes, with no pass', () => {
    const f = topFrame();
    expect(f.unload(true)).toBe(false);
    f.navigate({ emptyStack: true });
    expect(f.unload(true)).toBe(false);
    expect(f.said).toEqual([]);
  });

  it('the page’s own navigation in its script (location, a link’s click(), reload()): goes; a close after it in the same script is held', () => {
    const f = topFrame();
    f.navigate();
    expect(f.unload()).toBe(false);
    expect(f.unload()).toBe(true);
  });

  it.each([
    ['a same-document navigation (a hash)', (f: ReturnType<typeof topFrame>) => f.navigate({ sameDocument: true })],
    ['a download link (its navigate has a downloadRequest; it never unloads: Fable’s forge)', (f: ReturnType<typeof topFrame>) => f.navigate({ download: true })],
    ['a navigation the page cancelled', (f: ReturnType<typeof topFrame>) => f.navigate({ after: (e) => (e.defaultPrevented = true) })],
    ['a navigation the page intercepted', (f: ReturnType<typeof topFrame>) => (f.navigate(), f.intercepted())],
    ['a navigation in an earlier script (its microtask ran since)', (f: ReturnType<typeof topFrame>) => (f.navigate(), f.scriptEnds())],
    ['a navigation the browser dispatched (from an empty stack), then a close in the page’s own script', (f: ReturnType<typeof topFrame>) => f.navigate({ emptyStack: true })],
  ])('%s, then its close: held', (_what, before) => {
    const f = topFrame();
    before(f);
    expect(f.unload()).toBe(true);
  });

  it('a page-built beforeunload (dispatchEvent): nothing held, nothing said; a page-built navigate never lets a close through (Opus’s S2)', () => {
    const f = topFrame();
    expect(f.unload(false, true)).toBe(false);
    expect(f.said).toEqual([]);
    f.navigate({ untrusted: true });
    expect(f.unload()).toBe(true);
    expect(f.said).toEqual(['close']);
  });

  it('a frame of the page’s process (not the top): installs nothing, so its top’s own navigation is never held there (Sonnet’s B, #634 r2)', () => {
    const f = topFrame({ subframe: true });
    expect(f.count()).toBe(0);
    expect(f.unload()).toBe(false);
    expect(f.said).toEqual([]);
  });

  it('a browser-dispatched beforeunload that unloaded nothing (a 204, a download), then the page’s own close: held (the reset is load-bearing: Sonnet’s S, #634 r2)', () => {
    const f = topFrame();
    expect(f.unload(true)).toBe(false);
    expect(f.unload(false)).toBe(true);
  });

  it('a close() loop: every one held (no pass to ride: Fable’s review)', () => {
    const f = topFrame();
    for (let i = 0; i < 5; i++) expect(f.unload()).toBe(true);
  });

  it('no Navigation API: every in-script unload in the deadline held; one from an empty stack goes', () => {
    const f = topFrame({ navigation: false });
    expect(f.unload()).toBe(true);
    expect(f.unload(true)).toBe(false);
  });

  it('installed once a world: a second lease adds no second pair of listeners, and only moves the deadline', () => {
    const f = topFrame();
    expect(f.install()).toBe(true);
    expect(f.count()).toBe(2);
  });

  it('refuses a token that isn’t one', () => {
    expect(() => closeHold('x')).toThrow();
    expect(() => closeUntil('x', 'aaaaaaaa', 1)).toThrow();
    // Nor a lease key that isn't one (#635: it lands in the script).
    expect(() => closeUntil(TOKEN, "x'];alert(1)//", 1)).toThrow();
  });
});
