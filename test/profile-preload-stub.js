// Minimal test bridge for the real v1.0.4 profile launcher renderer.
const { contextBridge } = require('electron');

let profiles = [];
let activeProfileId = null;
let activeProfileName = '';
let monitors = [];
const listeners = [];
const calls = [];
let nextId = 1;

function snapshot() {
  return {
    monitors,
    checking: [],
    pausedAll: false,
    historyDays: 7,
    profiles: profiles.map((p) => Object.assign({}, p, { active: p.id === activeProfileId })),
    activeProfileId,
    activeProfileName,
    now: Date.now(),
    modules: {},
  };
}

function emit() {
  const next = snapshot();
  listeners.forEach((listener) => listener(next));
}

function activate(profile) {
  activeProfileId = profile.id;
  activeProfileName = profile.name;
  monitors = profile.monitors || [];
}

contextBridge.exposeInMainWorld('api', {
  getState: async () => snapshot(),
  profileList: async () => ({ ok: true, profiles: snapshot().profiles, activeProfileId }),
  profileCreate: async (name) => {
    calls.push({ type: 'profile-create', name });
    const profile = { id: 'profile-' + nextId++, name: String(name || '').trim(), monitorCount: 0, monitors: [] };
    profiles.push(profile);
    activate(profile);
    emit();
    return { ok: true, activeProfileId, activeProfileName, profiles: snapshot().profiles };
  },
  profileSwitch: async (id) => {
    calls.push({ type: 'profile-switch', id });
    const profile = profiles.find((p) => p.id === id);
    if (!profile) return { ok: false, error: 'Missing profile' };
    activate(profile);
    emit();
    return { ok: true, activeProfileId, activeProfileName, profiles: snapshot().profiles };
  },
  onState: (callback) => {
    listeners.push(callback);
    return () => {};
  },
  onOpenMonitor: () => () => {},
  // Renderer boot registers these optional hooks.
  getWindowState: async () => ({}),
  onWindowState: () => () => {},
  setPausedAll: async () => {},
  moduleGetSettings: async () => ({ ok: false }),
  moduleSetSettings: async () => ({ ok: false }),
  getCalls: async () => calls.slice(),
});
