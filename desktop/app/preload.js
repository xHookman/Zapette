// The only bridge between the interface and Electron: the headers of the stream being played.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zapette', {
  setStreamHeaders: (rules) => ipcRenderer.invoke('zapette:set-stream-headers', rules),
});
