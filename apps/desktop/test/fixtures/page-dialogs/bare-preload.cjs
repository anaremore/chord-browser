// bare.cjs' preload, in every frame: Chromium's prompt() from a world of Chord's own, as page-prompt.ts asks it.
/* oxlint-disable typescript/no-require-imports -- Electron loads it as it is, with nothing built. */
const { contextBridge, webFrame } = require('electron');

const worldPrompt = (message) => {
  let answer = 'no answer before the call returned';
  webFrame.executeJavaScriptInIsolatedWorld(4470, [{ code: `prompt(${JSON.stringify(message)}, "before")` }], false, (result) => (answer = result));
  return answer;
};
contextBridge.executeInMainWorld({ func: (ask) => (globalThis.worldPrompt = ask), args: [worldPrompt] });
// In a frame, Electron's prompt comes after this, by assigning it (page-prompt.ts waits for it so).
contextBridge.executeInMainWorld({
  func: () => {
    const page = globalThis;
    const there = page.prompt;
    page.electronsCame = 'not after the preload';
    const own = (value) => Object.defineProperty(page, 'prompt', { value, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(page, 'prompt', {
      get: () => there,
      set: (value) => {
        page.electronsCame = 'assigned after the preload';
        own(value);
      },
      enumerable: true,
      configurable: true,
    });
  },
});
// A blank frame has no preload: page-prompt.ts mends it from here, at its `load` in this document, which comes as it's put
// in, with Electron's prompt already in it; and asks Chromium's for it, by its way from this frame.
const worldPromptAt = (way, message) => {
  let answer = 'no answer before the call returned';
  webFrame.executeJavaScriptInIsolatedWorld(4470, [{ code: `${JSON.stringify(way)}.reduce((w, i) => w[i], window).prompt(${JSON.stringify(message)}, "before")` }], false, (result) => (answer = result));
  return answer;
};
contextBridge.executeInMainWorld({
  func: (ask) => {
    const page = globalThis;
    page.worldPromptAt = ask;
    page.blankLoads = [];
    page.document.addEventListener(
      'load',
      (event) => {
        const frame = event.target.contentWindow;
        const own = Object.getOwnPropertyDescriptor(frame, 'prompt');
        let said;
        try {
          said = String(frame.prompt('At its load'));
        } catch (error) {
          said = String(error);
        }
        page.blankLoads.push(`${frame.location.href}, ${own && 'value' in own ? 'its own' : 'not its own'}: ${said}`);
      },
      true,
    );
  },
  args: [worldPromptAt],
});
