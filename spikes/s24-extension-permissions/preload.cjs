// Runs in every page of the spike's session, as the extension library's preload does in Chord.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

if (process.type !== 'service-worker') {
  if (location.protocol === 'chrome-extension:') {
    // What `permissions.request` is in Chord: a call to main, answered when you've chosen.
    contextBridge.exposeInMainWorld('ask', () => ipcRenderer.invoke('ask'));
  } else {
    // Way 2: main has code run in the extension's own world, if this page has one.
    ipcRenderer.on('run-in-world', async (_event, extensionId, code) => {
      const seen = [];
      for (const id of webFrame.getIsolatedWorlds?.() ?? []) {
        if (id < 1 << 20 || id >= 1 << 29) continue;
        const own = await webFrame.executeJavaScriptInIsolatedWorld(id, [{ code: 'globalThis.chrome?.runtime?.id' }]);
        seen.push({ world: id, own });
        if (own !== extensionId) continue;
        const result = await webFrame.executeJavaScriptInIsolatedWorld(id, [{ code }]).then(
          (value) => ({ value }),
          (error) => ({ error: String(error) }),
        );
        return ipcRenderer.send('ran-in-world', { ...result, seen });
      }
      ipcRenderer.send('ran-in-world', { error: 'no world of its here', seen });
    });
  }
}
