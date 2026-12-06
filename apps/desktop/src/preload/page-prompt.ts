/**
 * `prompt()` in a tab's pages (#240). Electron puts one that throws *prompt() is not supported.* (its window_setup.cc)
 * in each frame whose world it sets up, before any script and with no setting for it: the top frame, and, since the
 * session's preloads load in every frame (#922), every frame below it too, its own world and the preloads' alike. A world
 * of Chord's own that Electron doesn't set up (PROMPT_WORLD) keeps Chromium's. So the first time Electron's throws, the
 * page's `prompt` asks Chromium's there instead, for the same frame: Chromium asks for that frame, as in every other
 * browser, and Chord shows it (main/page-dialogs.ts).
 *
 * The page's side (`mendPrompt`) runs in the page's world before the page's first script, and keeps its own hold of what
 * it uses, so a page that changes those changes nothing here. A page that sets `prompt` itself has its own. Of Chord's, it
 * has one function (`chromiumsPrompt`, through the bridge), which takes two strings and gives back the answer: what the
 * page could already have from `prompt()`.
 *
 * What a page can see of it: `String(prompt)` is `function () { [native code] }`, without the name Chromium's has (a
 * Proxy's is, as page.ts' others are). Its name, length and property are Chromium's; so are its errors, but for a
 * `Symbol` given it, whose TypeError has the language's words rather than Chromium's. Called on another window of the
 * page's own, it says *Illegal invocation*, where Chromium's would ask for that window.
 *
 * Electron's refusal is told by its words. If Electron changes them, or stops putting it there, page-dialogs.spec.ts'
 * *Electron still replaces prompt()* fails: then this is changed, or goes. That test also holds what this rests on: that
 * PROMPT_WORLD's `prompt` is Chromium's in a frame, and answers before the call returns.
 */
export const ELECTRON_REFUSES = 'prompt() is not supported.';

/** No other world of Chord's: Electron sets up only a page's own and its preloads'. */
export const PROMPT_WORLD = 4470;

interface Worlds {
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[], userGesture?: boolean, callback?: (result: unknown, error: unknown) => void): Promise<unknown>;
}

/**
 * Chromium's `prompt()` for this frame, from the preloads' world: run in PROMPT_WORLD, whose script runs, and answers,
 * before this returns. If ever it didn't, the answer is `null`, as if you'd cancelled.
 */
export function chromiumsPrompt(frame: Worlds, message: string, text: string): string | null {
  let answer: string | null = null;
  const code = `prompt(${JSON.stringify(String(message))}, ${JSON.stringify(String(text))})`;
  frame
    .executeJavaScriptInIsolatedWorld(PROMPT_WORLD, [{ code }], false, (result) => {
      answer = typeof result === 'string' ? result : null;
    })
    .catch(() => undefined);
  return answer;
}

/** Put into the page's world whole (contextBridge.executeInMainWorld): it can use nothing outside itself. */
export function mendPrompt(refusal: string, chromiums: (message: string, text: string) => string | null): void {
  type Fn = (...args: unknown[]) => unknown;
  const page = globalThis as unknown as { prompt?: unknown; top: unknown };
  const { apply, defineProperty } = Reflect;
  const PageError = Error;
  const PageTypeError = TypeError;
  // As Chromium's: missing or undefined is '', anything else its string (a Symbol throws).
  const text = (value: unknown): string => (value === undefined ? '' : `${value as string}`);
  let refused = false;
  const mended = (electrons: Fn) =>
    new Proxy(electrons, {
      apply(target, self, args: unknown[]) {
        if (!refused) {
          try {
            return apply(target, self, args);
          } catch (error) {
            if (!(error instanceof PageError) || error.message !== refusal) throw error;
          }
          refused = true;
        }
        // As Chromium's, called on anything but the page's window.
        if (self !== undefined && self !== null && self !== page) throw new PageTypeError('Illegal invocation');
        return chromiums(text(args[0]), text(args[1]));
      },
    });
  const own = (value: unknown) => defineProperty(page, 'prompt', { value, writable: true, enumerable: true, configurable: true });
  const there = page.prompt;
  if (typeof there !== 'function') return;
  // At the top, Electron's is there before this runs. In a frame below, it's put there after, by assigning it, and before
  // the page's first script: so it's mended as it comes, and from then on it's as at the top.
  if (page.top === globalThis) {
    own(mended(there as Fn));
    return;
  }
  defineProperty(page, 'prompt', {
    get: () => there,
    set: (electrons: unknown) => {
      own(typeof electrons === 'function' ? mended(electrons as Fn) : electrons);
    },
    enumerable: true,
    configurable: true,
  });
}
