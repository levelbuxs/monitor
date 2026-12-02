const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  getWindowState: () => ipcRenderer.invoke('window:state'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),

  onWindowState: (callback) => {
    const handler = (_event, next) => callback(next);
    ipcRenderer.on('window:state', handler);
    return () => ipcRenderer.removeListener('window:state', handler);
  },
  getHistory: (id) => ipcRenderer.invoke('history:get', id),
  addMonitor: (spec) => ipcRenderer.invoke('monitor:add', spec),
  updateMonitor: (id, patch) => ipcRenderer.invoke('monitor:update', id, patch),
  removeMonitor: (id) => ipcRenderer.invoke('monitor:remove', id),
  checkNow: (id) => ipcRenderer.invoke('monitor:check', id),
  preview: (url, spec, ignoreWords) => ipcRenderer.invoke('monitor:preview', url, spec, ignoreWords),
  pageTitle: (url) => ipcRenderer.invoke('page:title', url),
  pickElement: (url) => ipcRenderer.invoke('picker:open', url),
  pickElements: (url) => ipcRenderer.invoke('picker:open-many', url),
  pickPage: (url, initial) => ipcRenderer.invoke('picker:open-studio', url, initial),
  cancelPicker: () => ipcRenderer.invoke('picker:cancel-current'),
  summarize: (id) => ipcRenderer.invoke('ollama:summarize', id),
  setOllamaEnabled: (value) => ipcRenderer.invoke('ollama:set-enabled', value),
  setPausedAll: (value) => ipcRenderer.invoke('app:pause-all', value),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),

  onState: (callback) => {
    const handler = (_event, next) => callback(next);
    ipcRenderer.on('state:update', handler);
    return () => ipcRenderer.removeListener('state:update', handler);
  },

  onOpenMonitor: (callback) => {
    const handler = (_event, id) => callback(id);
    ipcRenderer.on('ui:open-monitor', handler);
    return () => ipcRenderer.removeListener('ui:open-monitor', handler);
  },
});
