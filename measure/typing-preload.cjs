const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('painted', (time) => ipcRenderer.send('painted', time));
