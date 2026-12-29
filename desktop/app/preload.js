// The only bridge between the interface and Electron.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zapette', {
  /** Headers of the stream being played, which a page may not set itself. */
  setStreamHeaders: (rules) => ipcRenderer.invoke('zapette:set-stream-headers', rules),
  version: () => ipcRenderer.invoke('zapette:version'),
  installUpdate: (release) => ipcRenderer.invoke('zapette:install-update', release),
});
