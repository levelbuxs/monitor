const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  communityGetAccount: () => ipcRenderer.invoke('community:get-account'),
  communitySetBaseUrl: (url) => ipcRenderer.invoke('community:set-base-url', url),
  communityLogin: (credentials) => ipcRenderer.invoke('community:login', credentials),
  communityLogout: () => ipcRenderer.invoke('community:logout'),
  communityOpenSite: () => ipcRenderer.invoke('community:open-site'),
  // v1.0.4 named profiles: create + switch; only one profile can be active.
  profileList: () => ipcRenderer.invoke('profile:list'),
  profileCreate: (name) => ipcRenderer.invoke('profile:create', name),
  profileSwitch: (id) => ipcRenderer.invoke('profile:switch', id),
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
  setPausedAll: (value) => ipcRenderer.invoke('app:pause-all', value),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),

  setHistoryDays: (days) => ipcRenderer.invoke('app:set-history-days', days),

  // Optional v1.0.2 modules: toggleable settings for domain rate limiting,
  // check log health, and webhook alerts. All default disabled.
  moduleGetSettings: (moduleName) => ipcRenderer.invoke('module:get-settings', moduleName),
  moduleSetSettings: (moduleName, settings) => ipcRenderer.invoke('module:set-settings', moduleName, settings),
  moduleGetStats: (moduleName) => ipcRenderer.invoke('module:get-stats', moduleName),
  webhookTest: (url) => ipcRenderer.invoke('module:webhook-test', url),

  // v1.0.3: notification center and monitor notify-action handlers.
  notificationGetAvailableMethods: () => ipcRenderer.invoke('notification:get-available-methods'),
  monitorSetNotifyAction: (id, action) => ipcRenderer.invoke('monitor:set-notify-action', id, action),
  monitorGetNotifyAction: (id) => ipcRenderer.invoke('monitor:get-notify-action', id),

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
