/**
 * `prompt()` in a tab's pages (#240). Electron puts one that throws *prompt() is not supported.* (its window_setup.cc)
 * in each frame whose world it sets up, before any script and with no setting for it: the top frame; since the session's
 * preloads load in frames too (#922), each frame they load in, its own world and the preloads' alike; and a blank frame
 * (about:blank: no address, or made by a script), which has no preload. A world of Chord's own that Electron doesn't set
 * up (PROMPT_WORLD) keeps Chromium's. So the first time Electron's throws, the page's `prompt` asks Chromium's there
 * instead, for the same frame: Chromium asks for that frame, as in every other browser, and Chord shows it
 * (main/page-dialogs.ts).
 *
 * The page's side (`mendPrompt`) runs in the page's world before the page's first script, and keeps its own hold of what
 * it uses, so a page that changes those changes nothing here. A page that sets `prompt` itself has its own. Of Chord's, it
 * has one function (`chromiumsPrompt`, through the bridge), which takes two strings and the way to a frame of the page's
 * own, and gives back the answer: what the page could already have from `prompt()`.
 *
 * A blank frame of the top page's own is mended from the page's world, as it's made: its `load` there comes as it's put
 * in the page, before the next line of the page's script, with Electron's already in it. Then so are blank frames in it.
 * So is a blank `<object>`'s. These keep Electron's, which throws: a blank frame in a frame with preloads of its own (a
 * site's frame: watching every frame for them costs each frame's process memory); a blank frame of a document the page
 * has written anew (`document.open()`, which takes the listener away); one in a shadow root (its `load` stays there); one at
 * `about:blank#…`, which gets no `load` at all; an `<embed>`'s, whose window can't be had from it; and a frameset's
 * `<frame>`, which isn't looked into.
 *
 * What a page can see of it: `String(prompt)` is `function () { [native code] }`, without the name Chromium's has (a
 * Proxy's is, as page.ts' others are). Its name, length and property are Chromium's; so are its errors, but for a
 * `Symbol` given it, whose TypeError has the language's words rather than Chromium's. Called on another window of the
 * page's own, it says *Illegal invocation*, where Chromium's would ask for that window.
 *
 * Electron's refusal is told by its words. If Electron changes them, or stops putting it there, page-dialogs.spec.ts'
 * *Electron still replaces prompt()* fails: then this is changed, or goes. That test also holds what this rests on.
 */
export const ELECTRON_REFUSES = 'prompt() is not supported.';

/** No other world of Chord's: Electron sets up only a page's own and its preloads'. */
export const PROMPT_WORLD = 4470;

interface Worlds {
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[], userGesture?: boolean, callback?: (result: unknown, error: unknown) => void): Promise<unknown>;
}

/**
 * Chromium's `prompt()`, from the preloads' world: run in PROMPT_WORLD, whose script runs, and answers, before this
 * returns. `way` is the frame's, from this one: '' for this frame, '0.2' for its first frame's third. If ever it didn't
 * answer, or the frame isn't there, the answer is `null`, as if you'd cancelled.
 */
export function chromiumsPrompt(frame: Worlds, message: string, text: string, way = ''): string | null {
  if (typeof way !== 'string' || !/^(?:\d{1,4}(?:\.\d{1,4}){0,31})?$/.test(way)) return null;
  const steps = way === '' ? [] : way.split('.').map(Number);
  let answer: string | null = null;
  const code = `${JSON.stringify(steps)}.reduce((w, i) => w[i], window).prompt(${JSON.stringify(String(message))}, ${JSON.stringify(String(text))})`;
  frame
    .executeJavaScriptInIsolatedWorld(PROMPT_WORLD, [{ code }], false, (result) => {
      answer = typeof result === 'string' ? result : null;
    })
    .catch(() => undefined);
  return answer;
}

/** Put into the page's world whole (contextBridge.executeInMainWorld): it can use nothing outside itself. */
export function mendPrompt(refusal: string, chromiums: (message: string, text: string, way: string) => string | null): void {
  type Fn = (...args: unknown[]) => unknown;
  interface Win {
    prompt?: unknown;
    top: unknown;
    document: object;
    location: { href: string; protocol: string; pathname: string };
    Proxy: ProxyConstructor;
    TypeError: new (message: string) => Error;
    EventTarget: { prototype: { addEventListener: Fn } };
    HTMLIFrameElement: { prototype: object };
    HTMLObjectElement: { prototype: object };
    Element: { prototype: object };
    WeakSet: WeakSetConstructor;
    [index: number]: unknown;
  }
  const page = globalThis as unknown as Win;
  const { apply, defineProperty, getOwnPropertyDescriptor } = Reflect;
  /** The documents whose prompt is mended. */
  const ours = new page.WeakSet<object>();
  const { add, has } = page.WeakSet.prototype;
  // As Chromium's: missing or undefined is '', anything else its string (a Symbol throws).
  const text = (value: unknown): string => (value === undefined ? '' : `${value as string}`);
  const refuses = (error: unknown) => typeof error === 'object' && error !== null && getOwnPropertyDescriptor(error, 'message')?.value === refusal;

  /**
   * `win`'s prompt over Electron's, for the document it has now; `way` finds `win` from this frame, or says it's gone.
   * Kept after `win` has moved on to another document, it asks nothing: that's a cancel, as it would be in a frame that's
   * gone (asking on through here for a window gone to another site took the caller's renderer down; measured in Chord).
   * Electron's alone doesn't.
   */
  const mended = (win: Win, electrons: Fn, way: () => string | undefined) => {
    const { Proxy: WinProxy, TypeError: WinTypeError } = win;
    const held = win.document;
    let refused = false;
    const fn = new WinProxy(electrons, {
      apply(target, self, args: unknown[]) {
        try {
          if (win.document !== held) return null;
        } catch {
          return null;
        }
        if (!refused) {
          try {
            return apply(target, self, args);
          } catch (error) {
            if (!refuses(error)) throw error;
          }
          refused = true;
        }
        // As Chromium's, called on anything but its window.
        if (self !== undefined && self !== null && self !== win) throw new WinTypeError('Illegal invocation');
        const message = text(args[0]);
        const words = text(args[1]);
        const there = way();
        return there === undefined ? null : chromiums(message, words, there);
      },
    });
    apply(add, ours, [held]);
    return fn;
  };
  const own = (win: Win, value: unknown) => defineProperty(win, 'prompt', { value, writable: true, enumerable: true, configurable: true });

  /** Blank frames of `win`'s document, as each is put in it: theirs mended, and blank frames in them in turn. */
  const watch = (win: Win, way: () => string | undefined) => {
    try {
      const frameWindow = getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'contentWindow')?.get as Fn;
      const objectWindow = getOwnPropertyDescriptor(win.HTMLObjectElement.prototype, 'contentWindow')?.get as Fn;
      const nameOf = getOwnPropertyDescriptor(win.Element.prototype, 'localName')?.get as Fn;
      const onLoad = (event: { target: unknown }) => {
        let child: Win;
        try {
          // Most of what loads is an image or a script: only a frame, or an object's, is looked into.
          const name = apply(nameOf, event.target, []);
          if (name !== 'iframe' && name !== 'object') return;
          child = apply(name === 'iframe' ? frameWindow : objectWindow, event.target, []) as Win;
          if (!child) return;
          // about:blank, with a query or a hash or not: from the Location's own fields, which a page can't change, never
          // with a RegExp, whose methods it can.
          const { protocol, pathname } = child.location;
          if (protocol !== 'about:' || pathname !== 'blank' || apply(has, ours, [child.document])) return;
          const electrons = child.prompt;
          if (typeof electrons !== 'function') return;
          const childWay = () => {
            const up = way();
            if (up === undefined) return undefined;
            for (let i = 0; ; i++) {
              const frame = win[i];
              if (frame === undefined) return undefined;
              if (frame === child) return up === '' ? `${i}` : `${up}.${i}`;
            }
          };
          own(child, mended(child, electrons as Fn, childWay));
          watch(child, childWay);
        } catch {
          // Another site's (it has its own preload), or gone.
        }
      };
      apply(win.EventTarget.prototype.addEventListener, win.document, ['load', onLoad, true]);
    } catch {
      // A document that can't be listened to: its blank frames keep Electron's.
    }
  };

  const there = page.prompt;
  if (typeof there !== 'function') return;
  const here = () => '';
  // At the top, Electron's is there before this runs. In a frame below, it's put there after, by assigning it, and before
  // the page's first script: so it's mended as it comes, and from then on it's as at the top. Only the top page watches
  // for blank frames: taking what the watch holds costs each frame's process memory (about 0.15 MB, measured), and a
  // page of many sites' frames has a process for each.
  if (page.top === globalThis) {
    watch(page, here);
    own(page, mended(page, there as Fn, here));
    return;
  }
  defineProperty(page, 'prompt', {
    get: () => there,
    set: (electrons: unknown) => {
      own(page, typeof electrons === 'function' ? mended(page, electrons as Fn, here) : electrons);
    },
    enumerable: true,
    configurable: true,
  });
}
