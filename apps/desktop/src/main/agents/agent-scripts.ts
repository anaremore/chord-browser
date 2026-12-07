/**
 * Scripts the hold runs in an agent's tab (agents/pickers.ts), each before the code it guards against.
 */

/**
 * Run in a dedicated worker of an agent's tab before it starts: it can read (GET, HEAD), never send (#112 review 3:
 * a dedicated worker's requests never pass through its page's Fetch, and it has none of its own). Its `fetch` and XHR
 * are replaced where they're defined, for good (not writable, not configurable). Every built-in it calls is taken
 * when it installs, before the worker's own code runs, so nothing that code replaces later is ever called (round 4
 * of #112: `Set.prototype.has`, `String.prototype.toUpperCase`, `Function.prototype.call`, `Request`'s method getter,
 * an array's iterator). `fetch` makes its own `Request` (fixed once made) and reads its method through the getter
 * taken at install; XHR keeps the method `open` was given only once the real `open` took it (an `open` that throws
 * leaves the last one), and passes its arguments without spreading them. What it would send, it can hand its page,
 * whose sends are held and asked about. Answers `true` once it's in place.
 */
export const WORKER_READS_ONLY = String.raw`(() => {
  const apply = Reflect.apply;
  const getProto = Object.getPrototypeOf;
  const hasOwn = Object.prototype.hasOwnProperty;
  const define = Object.defineProperty;
  const describe = Object.getOwnPropertyDescriptor;
  const RealString = String;
  const RealTypeError = TypeError;
  const RealPromise = Promise;
  const reject = Promise.reject;
  const upper = String.prototype.toUpperCase;
  const RealWeakMap = WeakMap;
  const mapGet = WeakMap.prototype.get;
  const mapSet = WeakMap.prototype.set;
  const RealRequest = self.Request;
  const methodOf = RealRequest ? describe(RealRequest.prototype, 'method').get : null;
  const reads = (method) => method === 'GET' || method === 'HEAD';
  const no = () => new RealTypeError('A worker can’t send data from a tab an agent is using.');
  let owner = self;
  while (owner && !apply(hasOwn, owner, ['fetch'])) owner = getProto(owner);
  const realFetch = owner ? owner.fetch : null;
  if (realFetch) {
    if (!RealRequest || !methodOf) return false;
    define(owner, 'fetch', {
      value: function fetch(input, init) {
        let request;
        try {
          request = new RealRequest(input, init);
        } catch (e) {
          return apply(reject, RealPromise, [e]);
        }
        if (!reads(apply(methodOf, request, []))) return apply(reject, RealPromise, [no()]);
        return apply(realFetch, self, [request]);
      },
      writable: false,
      configurable: false,
      enumerable: true,
    });
  }
  const X = self.XMLHttpRequest;
  if (X) {
    const P = X.prototype;
    const realOpen = P.open;
    const realSend = P.send;
    const methods = new RealWeakMap();
    define(P, 'open', {
      value: function open(method, url, async, user, password) {
        const m = apply(upper, RealString(method), []);
        const n = arguments.length;
        const args = n <= 2 ? [m, url] : n === 3 ? [m, url, async] : n === 4 ? [m, url, async, user] : [m, url, async, user, password];
        const result = apply(realOpen, this, args);
        apply(mapSet, methods, [this, m]);
        return result;
      },
      writable: false,
      configurable: false,
    });
    define(P, 'send', {
      value: function send() {
        const m = apply(mapGet, methods, [this]);
        if (m !== undefined && !reads(m)) throw no();
        return apply(realSend, this, arguments);
      },
      writable: false,
      configurable: false,
    });
  }
  return true;
})()`;

/**
 * What a print stub captures as it installs, before the page's code can swap any of it (#336): the agent's tab's
 * (PAGE_LACKS) and a tab of yours' (PAGE_PRINT_ASKS, #338). In scope: `Doc`, the page's Document.
 */
const PRINT_INTRINSICS = String.raw`const apply = Reflect.apply;
    const define = Object.defineProperty;
    const toText = String;
    const lower = String.prototype.toLowerCase;
    const exec = Doc.prototype.execCommand;
    const Told = self.CustomEvent;
    const Plain = self.Event;
    const dispatch = EventTarget.prototype.dispatchEvent;
    const here = self;
    const ownGet = Object.getOwnPropertyDescriptor;
    const protoOf = Object.getPrototypeOf;
    const ignore = function () {};`;

/**
 * Document.prototype.execCommand, wrapped (#336): never configurable, an accessor whose setter ignores what it's given
 * (Opus's S2), native's shape (one declared argument; a Symbol, or no command, throws native's TypeError: Neon's N1,
 * Opus's N5). Its command is made a string once and given on as that string, never the raw argument (a toString that
 * answers "copy", then "print", can't slip by). `onPrint` runs for "print" in any case; it may return, or fall through
 * to the original with "print".
 */
const execCommandAsks = (onPrint: string) => String.raw`if (typeof exec === 'function') {
      const Mistype = TypeError;
      const execNot = function execCommand(command) {
        if (arguments.length < 1) throw new Mistype("Failed to execute 'execCommand' on 'Document': 1 argument required, but only 0 present.");
        if (typeof command === 'symbol') throw new Mistype('Cannot convert a Symbol value to a string');
        const name = toText(command);
        if (apply(lower, name, []) === 'print') { ${onPrint} }
        return apply(exec, this, [name, arguments[1], arguments[2]]);
      };
      try { define(Doc.prototype, 'execCommand', { get: () => execNot, set: ignore, enumerable: true, configurable: false }); } catch { /* left */ }
    }`;

/**
 * Run in every new document of an agent's tab, its frames' too (a script-made blank frame and a sandboxed one
 * included: the page preload never runs in those, round 4 of #112), before the page's own code: what could send out of
 * the hold's sight is gone. Shared workers (the site's, shared with your own tabs), deferred sends (`fetchLater`: they
 * go after the tab closes), and service workers (the site's, which could send for the page: on `postMessage`, by
 * background or periodic sync, by push). A page that looks for them finds none, as in a browser without them.
 */
export const PAGE_LACKS = String.raw`(() => {
  for (const name of ['SharedWorker', 'fetchLater']) {
    try { delete self[name]; } catch { /* not configurable: left */ }
  }
  try { delete Navigator.prototype.serviceWorker; } catch { /* left */ }
  // Print (#115 PR 2, Argon's B3): never in an agent's tab. The native dialog would open for a tab no one sees, and hold
  // its renderer. What it uses is captured now, before the page runs, so a page can't swap it: print is a constant
  // that only reports; execCommand turns its command into a string once, refuses "print" in any case, and gives the
  // original that same string, never the raw argument (a toString that answers "copy", then "print", can't slip by).
  // Workers have no print and no document: nothing to do there.
  const Doc = self.Document;
  if (Doc) {
    ${PRINT_INTRINSICS}
    const printKey = Symbol.for('chord.printHeld');
    // The parent's getter, captured (#336, Fable's N3): a page that replaces a frame's parent can't silence its note.
    let parentGet = null;
    for (let o = here; o && !parentGet; o = protoOf(o)) parentGet = (ownGet(o, 'parent') || {}).get || null;
    // Said through the outermost frame of this page's origin above this one (up to 8: #336, Fable's N1), whose preload
    // put a function there to tell main (#531). Never this frame first (Neon's NSF1): a blank frame has no preload of
    // its own, so a page could put its own there; the outermost such frame is the top, or another site's frame, each
    // with its preload's. Another site's parent can't be reached: the climb stops below it.
    const tell = (how) => {
      let at = here;
      for (let up = 0; up < 8; up++) {
        let next = null;
        try {
          next = parentGet ? apply(parentGet, at, []) : null;
          // Of this origin: its document can be reached (another site's throws).
          if (next && next !== at) void next.document;
          else next = null;
        } catch {
          next = null;
        }
        if (!next) break;
        at = next;
      }
      // Through the function the preload there put on its window as its document started, non-configurable (#531:
      // document.open() keeps the window, and so the function, as it never kept an event's listener), read by its own
      // descriptor. Where there's none (that frame has no preload of Chord's), the print is still refused, but the
      // agent isn't told (#560 round 1, S2).
      try {
        const said = ownGet(at, printKey);
        if (said && typeof said.value === 'function') apply(said.value, undefined, [how]);
      } catch { /* not told */ }
    };
    // As a real print does (#336, Fable's N4): beforeprint, then afterprint, so a page waiting on afterprint goes on.
    // Told first (Neon's NSF1): a frame that removes itself as print begins can't lose its note.
    const printed = (how) => {
      tell(how);
      try { apply(dispatch, here, [new Plain('beforeprint')]); } catch { /* left */ }
      try { apply(dispatch, here, [new Plain('afterprint')]); } catch { /* left */ }
    };
    // Never configurable, so delete and defineProperty fail, and the native print and execCommand stay out of reach.
    // print is a writable value (#336, Opus's NS1): a page may declare its own (function print, var print) or wrap it,
    // and its scripts run, with its own print from then on. execCommand is an accessor whose setter ignores what it's
    // given (Opus's S2): a page that wraps it, in strict code, never throws, and it's still the wrapper.
    const printNot = function print() { printed('print'); };
    try { define(here, 'print', { value: printNot, writable: true, enumerable: true, configurable: false }); } catch { /* left */ }
    ${execCommandAsks("printed('execCommand'); return false;")}
  }
  return true;
})()`;

/** #338: a tab's print token: what names its event and its binding. Main makes it (hex), one a tab, for its life. */
const isToken = (token: string): boolean => /^[0-9a-f]{16,64}$/.test(token);
/** The isolated world each frame of a tab of yours holds its prints in (the lease adds it by CDP, never the page). */
export const PRINT_HOLD_WORLD = 'chord-print-hold';
const printEvent = (token: string): string => `chord-print-${token}`;
export const printBinding = (token: string): string => `chordPrintHeld_${token}`;

/**
 * #338: a page's print in a tab of yours, in the page's world (the lease adds it to the documents of the page and of
 * each frame, in their own sessions, while it catches). Electron has no event before the print dialog and CDP no print
 * intercept, so the page's own call is where it's caught: print and execCommand('print') dispatch the tab's own event
 * (its name random, the tab's: a page can't know it) on this frame, and the frame's PRINT_HOLD_WORLD listener cancels
 * it while the lease holds prints there (printHold). Held: beforeprint and afterprint, as a print would, and nothing
 * printed. Not held (no lease, or it's over): the page's own print (the one there as this installed, read once: Neon's
 * N1), as itself; and execCommand as ever. Each frame asks itself, never its top: a detached frame (Neon's B1), a page
 * gone to a blob: (Neon's B2) or another site's frame (Fable's B1) holds as the top does, and prints again once the
 * lease is over. print and execCommand are each wrapped once (never configurable after), and each only if the page left
 * it configurable (Neon's SF4): a second lease finds them and leaves them (Argon's B2); a dispatch that throws holds it.
 */
export const printAsks = (token: string): string => {
  if (!isToken(token)) throw new Error('not a print token');
  return String.raw`(() => {
  const Doc = self.Document;
  if (!Doc) return true;
  ${PRINT_INTRINSICS}
  const EVENT = '${printEvent(token)}';
  // The window a document is printed in: the frame's own for print(); for execCommand, the document's (a frame's
  // execCommand called on another document, its frame then removed, prints that document: Neon's B1 on #346).
  const viewGet = (ownGet(Doc.prototype, 'defaultView') || {}).get || null;
  const windowOf = (doc) => {
    try { return viewGet ? apply(viewGet, doc, []) : here; } catch { return null; }
  };
  // Asked in that window; held if its hold cancels, or if it can't be asked (no window, a dispatch that throws).
  const asked = (how, at = here) => {
    if (!at) return true;
    try { return apply(dispatch, at, [new Told(EVENT, { __proto__: null, cancelable: true, detail: how })]) === false; } catch { return true; }
  };
  const quietly = (at = here) => {
    if (!at) return;
    try { apply(dispatch, at, [new Plain('beforeprint')]); } catch { /* left */ }
    try { apply(dispatch, at, [new Plain('afterprint')]); } catch { /* left */ }
  };
  // print's half on its own: a page's print getter that throws leaves print as it is, never execCommand unwrapped (Neon's
  // N1, round 2 of #346).
  try {
    const hadPrint = ownGet(here, 'print');
    if (!hadPrint || hadPrint.configurable !== false) {
      const current = hadPrint && 'value' in hadPrint ? hadPrint.value : here.print;
      const realPrint = typeof current === 'function' ? current : null;
      const printAsks = function print() {
        if (asked('print')) return void quietly();
        if (realPrint) return apply(realPrint, here, []);
      };
      define(here, 'print', { value: printAsks, writable: true, enumerable: true, configurable: false });
    }
  } catch { /* left */ }
  const hadExec = ownGet(Doc.prototype, 'execCommand');
  if (!hadExec || hadExec.configurable !== false) {
    ${execCommandAsks("const at = windowOf(this); if (asked('execCommand', at)) { quietly(at); return false; }")}
  }
  return true;
})()`;
};

/**
 * #338: where the hold's world keeps its state: symbol-keyed, never a name, since the page's named elements (an id, an
 * iframe's name) show on the window in every world, this one too, and would read as installed or as a deadline (Neon's
 * B1, round 2 of #346). The installed flag and the deadline, by the tab's token.
 */
const holdKeys = (token: string): string => `const HELD = Symbol.for('chord.printHold.${token}'); const UNTIL = Symbol.for('chord.printUntil.${token}');`;

/**
 * #338: each frame's hold, in PRINT_HOLD_WORLD (an isolated world: the page sees none of it). While the deadline in
 * that world (printUntil) is ahead, it cancels the tab's print event, before any other listener, and says so through
 * the tab's binding (main says it in the chat, once an action). Once a world: a second lease leaves it, and only moves
 * the deadline. Its listener added through EventTarget's own (the window's addEventListener can be a named element);
 * marked installed only once it is.
 */
export const printHold = (token: string): string => {
  if (!isToken(token)) throw new Error('not a print token');
  return String.raw`(() => {
  ${holdKeys(token)}
  if (self[HELD] === true) return true;
  if (typeof self[UNTIL] !== 'number') self[UNTIL] = 0;
  EventTarget.prototype.addEventListener.call(self, '${printEvent(token)}', (event) => {
    if (!(Date.now() < self[UNTIL])) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try { self['${printBinding(token)}']('print'); } catch { /* not said */ }
  }, true);
  self[HELD] = true;
  return true;
})()`;
};

/** #338: the hold's deadline in each frame's PRINT_HOLD_WORLD (a time in ms; 0: over). */
export const printUntil = (token: string, until: number): string => {
  if (!isToken(token)) throw new Error('not a print token');
  return `(() => { ${holdKeys(token)} self[UNTIL] = ${Math.max(0, Math.floor(until))}; return true; })()`;
};

/** #624: the isolated world the page's own close is held in while the assistant acts (the lease adds it by CDP). */
export const CLOSE_HOLD_WORLD = 'chord-close-hold';
export const closeBinding = (token: string): string => `chordCloseHeld_${token}`;

/**
 * #624: the close hold's state, symbol-keyed by the page's close token (its own: never the print hold's): installed, and
 * the deadlines, one per lease that holds it (#635, S2: a page can be one lease's tab and another's window of its
 * group; one lease ending never ends another's hold). In the hold's own world: the page never sees or sets them.
 */
const closeKeys = (token: string): string =>
  `const HELD = Symbol.for('chord.closeHold.${token}'); const UNTIL = Symbol.for('chord.closeUntil.${token}'); if (typeof self[UNTIL] !== 'object' || self[UNTIL] === null) self[UNTIL] = Object.create(null);`;
/** #635: a lease's own key among a page's close deadlines. */
const isLeaseKey = (key: string): boolean => /^[0-9a-f]{8,32}$/.test(key);

/**
 * #624: the page's top frame only, in CLOSE_HOLD_WORLD (the script is added in every frame of the page's process: a
 * same-process frame returns at once, or it would take its top's own navigation for an unload of its own and hold it:
 * Sonnet's B on #634 r2, measured). Electron destroys a page that closes itself right after its `close`
 * event, and what Fetch holds is sent as the page goes, so its close is held before that: while the deadline is ahead
 * (closeUntil), a beforeunload the page's own script set off, with no navigation of its own in that same script,
 * cancels the unload (Chromium asks no one: Electron's will-prevent-unload, which the lease leaves alone) and says so
 * through the tab's binding. The page stays, and what it sends on stays held.
 *
 * Told apart with no pass from main (Fable's review): two listeners, the first queuing a microtask the second checks.
 * A beforeunload dispatched from an empty stack runs microtasks between them (measured, Electron 45.5: Chord's own load
 * and reload, the page's form submit, meta refresh and history.back(), each a navigation); one dispatched inside the
 * page's script doesn't (its close(), from a click, a timer, a promise or a microtask; and its own location change,
 * link click() or reload(), each after its `navigate` event in that same script). So: in-script, and no cross-document
 * `navigate` event earlier in that same script (one queued microtask clears it), not a download (`downloadRequest`:
 * a download link fires `navigate` and never beforeunload), not intercepted or cancelled by the page: held.
 *
 * Not held (stated limits): a page that has never had a user gesture (Chromium keeps no cancel then; the assistant's
 * click and type give one); a close that runs no beforeunload in the top (a sandboxed frame's `top.close()`, a cross-site
 * frame's, an opener's `close()`); and a page's own capture beforeunload listener added before the lease that calls
 * `stopImmediatePropagation()`: this pair then never runs (measured, Sonnet on #634 r2; the page owns listener order).
 * Such a page closes; what it sends as it goes is held as far as Chord's own close reaches (control/leased-close.ts,
 * control/unload-wait.ts), within their stated limits.
 */
export const closeHold = (token: string): string => {
  if (!isToken(token)) throw new Error('not a close token');
  return String.raw`(() => {
  ${closeKeys(token)}
  // The top frame only (Sonnet's B on #634 r2): a same-process frame's beforeunload for its top's navigation isn't its own.
  try { if (self !== self.top) return true; } catch { return true; }
  if (self[HELD] === true) return true;
  // Held while any lease's deadline is ahead (#635, S2): 'tab' if a lease acting in this page has one, else 'member' if
  // a lease holding it as a window of its group has (each entry's own kind: #664 r1, S3, never the first install's).
  const ahead = () => {
    const now = Date.now();
    let member = false;
    for (const key in self[UNTIL]) {
      const e = self[UNTIL][key];
      if (!e || !(now < e.until)) continue;
      if (!e.member) return 'tab';
      member = true;
    }
    return member ? 'member' : null;
  };
  const add = EventTarget.prototype.addEventListener;
  const later = typeof queueMicrotask === 'function' ? queueMicrotask : (f) => Promise.resolve().then(f);
  // #664 r1 (Opus's S): your own click or key in this page, in the task it runs in only (a close its handler makes).
  let yours = false;
  const mine = (event) => {
    if (!event.isTrusted) return;
    yours = true;
    setTimeout(() => { yours = false; }, 0);
  };
  add.call(self, 'click', mine, true);
  add.call(self, 'keydown', mine, true);
  let going = null;
  try {
    const nav = self.navigation;
    if (nav) add.call(nav, 'navigate', (event) => {
      try {
        // A page-built NavigateEvent is never a navigation (Opus's S2 on #634).
        if (!event.isTrusted || event.destination.sameDocument || event.downloadRequest) return;
        going = event;
        later(() => { if (going === event) going = null; });
      } catch { /* not counted */ }
    }, true);
  } catch { /* none: every in-script unload in the deadline held */ }
  let emptied = false;
  add.call(self, 'beforeunload', (event) => {
    // Defence in depth: the second listener ignores an untrusted one anyway.
    if (!event.isTrusted) return;
    // Reset each time (load-bearing: a browser-dispatched one that unloaded nothing, a 204 or a download, would
    // otherwise leave it true for the page's next in-script close: Sonnet's S on #634 r2).
    emptied = false;
    later(() => { emptied = true; });
  }, true);
  add.call(self, 'beforeunload', (event) => {
    // A page's own dispatchEvent(new Event('beforeunload')) unloads nothing: never held, never said (Opus's S2 on #634).
    if (!event.isTrusted) return;
    const was = going;
    going = null;
    const held = ahead();
    if (!held) return;
    // A window of the group, closed by your own click or key there in this task (its Close): yours goes (#635's one
    // rule). Never in a page a lease acts in itself (the assistant's own click there).
    if (held === 'member' && yours) return;
    // Dispatched from an empty stack: a navigation the browser runs (Chord's, or the page's form or refresh), never a close.
    if (emptied) return;
    let navigating = false;
    try {
      // (transition is any in-flight one, not only this navigation's: rarely, a close is held that needn't be.)
      navigating = Boolean(was && !was.defaultPrevented && !(self.navigation && self.navigation.transition));
    } catch { /* held */ }
    if (navigating) return;
    event.preventDefault();
    event.returnValue = 'x';
    try { self['${closeBinding(token)}']('close'); } catch { /* not said */ }
  }, true);
  self[HELD] = true;
  return true;
})()`;
};

/**
 * #624: a lease's close-hold deadline in the page (ms; 0: over, its entry taken out: #664 r1, N3), its own entry only
 * (#635, S2: `lease`, its key). `member`: the page is a window of that lease's group, not the page it acts in (S3).
 */
export const closeUntil = (token: string, lease: string, until: number, member = false): string => {
  if (!isToken(token)) throw new Error('not a close token');
  if (!isLeaseKey(lease)) throw new Error('not a lease key');
  const at = Math.max(0, Math.floor(until));
  return at > 0
    ? `(() => { ${closeKeys(token)} self[UNTIL]['${lease}'] = { until: ${at}, member: ${member ? 'true' : 'false'} }; return true; })()`
    : `(() => { ${closeKeys(token)} delete self[UNTIL]['${lease}']; return true; })()`;
};
