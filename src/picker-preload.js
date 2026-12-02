const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__driftwatchPicker', {
  choose: (payload) => ipcRenderer.send('picker:choose', payload),
  chooseMany: (payload) => ipcRenderer.send('picker:choose-many', payload),
  applyStudio: (payload) => ipcRenderer.send('picker:studio-apply', payload),
  cancel: () => ipcRenderer.send('picker:cancel'),
});
