/* Driftwatch renderer: watchlist rows, add/edit form, page-copy history. */

// `window.api` is a global binding created by contextBridge, so the local
// reference gets a different name to avoid a redeclaration SyntaxError.
const bridge = window.api;

const els = {
  list: document.getElementById('list'),
  empty: document.getElementById('empty'),
  summary: document.getElementById('summary'),
  addBtn: document.getElementById('addBtn'),
  profilesBtn: document.getElementById('profilesBtn'),
  communityBtn: document.getElementById('communityBtn'),
  profilePickerRoot: document.getElementById('profilePickerRoot'),
  modalRoot: document.getElementById('modalRoot'),
  banner: document.getElementById('pausedBanner'),
  resumeAll: document.getElementById('resumeAllBtn'),
  winMin: document.getElementById('winMin'),
  winMax: document.getElementById('winMax'),
  winClose: document.getElementById('winClose'),
};

let state = { monitors: [], checking: [], historyDays: 7, modules: {}, profiles: [], activeProfileId: null, activeProfileName: '' };
let activeOverlay = null;
let historyRefresh = null;

// v1.0.4 profile launcher. The picker starts open; Back is enabled only when a
// profile was already active, and returning from it changes nothing.
let profilePickerOpen = true;
let profileDraftName = '';
let selectedProfileId = null;
let profileError = '';
let profileBusy = false;

const HISTORY_DAYS = [7, 14, 30];

const INTERVALS = [
  { v: 10, s: '10s', l: '10 seconds' },
  { v: 30, s: '30s', l: '30 seconds' },
  { v: 60, s: '1m', l: '1 minute' },
  { v: 300, s: '5m', l: '5 minutes' },
  { v: 900, s: '15m', l: '15 minutes' },
  { v: 1800, s: '30m', l: '30 minutes' },
  { v: 3600, s: '1h', l: '1 hour' },
  { v: 21600, s: '6h', l: '6 hours' },
  { v: 43200, s: '12h', l: '12 hours' },
  { v: 86400, s: '1d', l: '1 day' },
];

/* ---------------------------------------------------------------- helpers */

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtInterval(sec) {
  const n = Number(sec) || 0;
  if (n < 60) return n + ' sec';
  if (n < 3600) return Math.round(n / 60) + ' min';
  if (n < 86400) return Math.round(n / 3600) + ' h';
  return Math.round(n / 86400) + ' d';
}

function currentHistoryDays() {
  const days = Number(state.historyDays);
  return HISTORY_DAYS.indexOf(days) !== -1 ? days : 7;
}

// setHistoryDays may return the new setting, the whole state, or just an ok
// flag. Fall back to the clicked value when the result does not name a day.
function historyDaysFromResult(result, fallback) {
  if (typeof result === 'number' || typeof result === 'string') {
    const days = Number(result);
    if (HISTORY_DAYS.indexOf(days) !== -1) return days;
  }
  if (result && typeof result === 'object') {
    const candidates = [result.historyDays, result.days, result.value];
    for (const candidate of candidates) {
      const days = Number(candidate);
      if (HISTORY_DAYS.indexOf(days) !== -1) return days;
    }
  }
  return fallback;
}

function fmtRel(ts) {
  if (!ts) return 'never';
  const diff = Date.now() - ts;
  if (diff < 5000) return 'just now';
  if (diff < 60000) return Math.round(diff / 1000) + 's ago';
  if (diff < 3600000) return Math.round(diff / 60000) + ' min ago';
  if (diff < 86400000) return Math.round(diff / 3600000) + ' h ago';
  return Math.round(diff / 86400000) + ' d ago';
}

function fmtNext(ts) {
  if (!ts) return 'paused';
  const diff = ts - Date.now();
  if (diff <= 0) return 'checking soon';
  if (diff < 60000) return 'next in ' + Math.ceil(diff / 1000) + 's';
  if (diff < 3600000) return 'next in ' + Math.ceil(diff / 60000) + ' min';
  return 'next in ' + Math.ceil(diff / 3600000) + ' h';
}

function fmtDateTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function prettyUrl(url) {
  return String(url || '')
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '');
}

function shorten(text, length) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > length ? clean.slice(0, length - 1) + '…' : clean;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function statusLabel(monitor, checking) {
  if (checking) return 'Checking…';
  if (monitor.paused) return 'Paused';
  if (monitor.status === 'error') return 'Error';
  if (monitor.status === 'changed') return 'Changed';
  if (!monitor.current) return 'Waiting';
  return 'Up to date';
}

function buildIntervalSelect(monitor, useFullLabels) {
  const select = document.createElement('select');
  const known = INTERVALS.some((option) => option.v === monitor.intervalSec);
  const options = INTERVALS.slice();
  if (!known) options.push({ v: monitor.intervalSec, s: fmtInterval(monitor.intervalSec), l: fmtInterval(monitor.intervalSec) });

  options.forEach((option) => {
    const node = document.createElement('option');
    node.value = String(option.v);
    node.textContent = useFullLabels ? option.l : 'every ' + option.s;
    if (option.v === monitor.intervalSec) node.selected = true;
    select.append(node);
  });

  return select;
}

/* ------------------------------------------------------- additions-only diff */

// Ops for the changes view: removals are dropped unless explicitly asked for.
function changeOps(before, after, includeRemoved) {
  const ops = window.DiffText.diffWords(before, after);
  return includeRemoved ? ops : ops.filter((op) => op.t !== 'del');
}

/* ------------------------------------------------------------- page copy */

function blockKey(node) {
  return String(node.textContent || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

// A single container around several blocks (body > grid > cards) is unpacked
// one level, so each card is diffed on its own.
function expandBlockContainer(container) {
  const children = Array.from(container.children);
  return children.length === 1 && children[0].children.length > 1 ? Array.from(children[0].children) : children;
}

function htmlBlocks(html) {
  const source = String(html || '');
  if (!source.trim()) return { root: null, blocks: [] };

  const doc = new DOMParser().parseFromString('<div id="dw-root">' + source + '</div>', 'text/html');
  const root = doc.getElementById('dw-root');
  if (!root) return { root: null, blocks: [] };

  // A selected part is a presentation wrapper from the extractor. Diff the
  // blocks inside it, not the part as one giant block, or every new card would
  // green the whole section instead of just itself.
  const parts = Array.from(root.children).filter(
    (child) => child.classList && child.classList.contains('dw-part')
  );

  if (parts.length && parts.length === root.children.length) {
    const blocks = [];
    parts.forEach((part) => blocks.push(...expandBlockContainer(part)));
    return { root, blocks, parts };
  }

  return { root, blocks: expandBlockContainer(root) };
}

function versionBlocks(version) {
  if (!version) return [];
  const parsed = htmlBlocks(version.html);
  if (parsed.blocks.length) return parsed.blocks;

  const holder = document.createElement('div');
  String(version.text || '')
    .split('\n')
    .forEach((line) => holder.appendChild(el('div', null, line)));
  return Array.from(holder.children);
}

function firstToken(text) {
  const match = String(text || '').trim().toLowerCase().match(/[a-z0-9]+/);
  return match ? match[0] : '';
}

// A card whose price changed keeps almost all of its opening text; a different
// product that merely shares a brand word does not. Both the shared length and
// the shared proportion must be convincing, so "Widget D $7" is not mistaken
// for "Widget C $9".
function commonPrefixLength(a, b) {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index++;
  return index;
}

function bestMatch(text, candidates) {
  const token = firstToken(text);
  let best = null;
  let bestScore = 0;
  let examined = 0;

  for (const entry of candidates) {
    if (examined >= 12) break;
    if (!entry.text || firstToken(entry.text) !== token) continue;
    examined++;

    const shared = commonPrefixLength(entry.text, text);
    const longest = Math.max(entry.text.length, text.length) || 1;
    const score = shared / longest;

    if (shared >= 8 && score >= 0.75 && score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return best;
}

// Wrap only the newly added words inside a block instead of greening the whole
// card, when the same block existed before with different text.
function markWordAdditions(block, previousText) {
  const currentText = block.textContent || '';
  const ops = window.DiffText.diffWords(String(previousText || ''), currentText);
  const ranges = [];
  let offset = 0;

  ops.forEach((op) => {
    if (op.t === 'del') return;
    if (op.t === 'ins' && op.v.trim()) ranges.push([offset, offset + op.v.length]);
    offset += op.v.length;
  });

  if (!ranges.length) return false;

  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  let position = 0;
  let node;
  while ((node = walker.nextNode())) {
    const length = node.nodeValue.length;
    nodes.push({ node, start: position, end: position + length });
    position += length;
  }

  let marked = false;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const [from, to] = ranges[i];
    for (const entry of nodes) {
      const sliceFrom = Math.max(from, entry.start);
      const sliceTo = Math.min(to, entry.end);
      if (sliceFrom >= sliceTo) continue;
      try {
        const range = document.createRange();
        range.setStart(entry.node, sliceFrom - entry.start);
        range.setEnd(entry.node, sliceTo - entry.start);
        const span = document.createElement('span');
        span.setAttribute('data-dw', 'word');
        range.surroundContents(span);
        marked = true;
      } catch (_) {
        /* selection crossed elements; leave that bit unmarked */
      }
    }
  }

  return marked;
}

const COPY_STYLES = `
  <style>
    body { margin: 0; padding: 16px 18px; background: #fff; color: #0f172a;
      font: 13px/1.55 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
    a { color: #2563eb; text-decoration: none; cursor: pointer; }
    a:hover { text-decoration: underline; }
    img { max-width: 100%; height: auto; }
    h1, h2, h3, h4 { margin: 0 0 6px; line-height: 1.3; }
    p { margin: 0 0 6px; }
    ul, ol { margin: 0 0 6px; padding-left: 18px; }
    table { border-collapse: collapse; max-width: 100%; }
    td, th { padding: 2px 6px; }
    [data-dw="new"] { outline: 2px solid #10b981; outline-offset: 2px; border-radius: 5px;
      background: rgba(16, 185, 129, 0.12); }
    [data-dw="word"] { border-radius: 2px; background: rgba(16, 185, 129, 0.24);
      box-shadow: inset 0 -2px 0 #10b981; }
    .dw-part + .dw-part { margin-top: 12px; padding-top: 12px; border-top: 1px dashed #e2e8f0; }
    .dw-part[data-part]::before { content: attr(data-part); display: block; margin: 0 0 6px;
      font: 600 10px/1.4 "Segoe UI", sans-serif; color: #64748b; letter-spacing: 0.06em;
      text-transform: uppercase; }
    /* A selector can match a long list of inline headlines (a search page).
       Each matched element is a direct child of .dw-part, so give every one
       its own row; otherwise they all run together on a single line. */
    .dw-part > * { display: block; }
    .dw-part > * + * { margin-top: 9px; padding-top: 9px; border-top: 1px dashed #eef2f8; }
    .dw-part > a, .dw-part > span, .dw-part > p { overflow-wrap: anywhere; }
  </style>
`;

// Renders the stored markup of the selected content, with blocks that are new
// since the previous version outlined in green.
function buildPageCopy(monitor, current, older) {
  const parsed = htmlBlocks(current && current.html);
  const previousKeys = new Set();
  const previousBlocks = versionBlocks(older).map((block) => ({
    block,
    text: String(block.textContent || ''),
  }));
  previousBlocks.forEach((entry) => {
    const key = blockKey(entry.block);
    if (key) previousKeys.add(key);
  });

  let body = '';

  if (parsed.blocks.length) {
    parsed.blocks.forEach((block) => {
      const key = blockKey(block);
      if (!key) return;
      if (!previousKeys.size || previousKeys.has(key)) return;

      const match = bestMatch(String(block.textContent || ''), previousBlocks);
      if (match) {
        // Same block, changed content: highlight only the added words. If the
        // block only lost text, nothing is highlighted (additions only).
        markWordAdditions(block, match.text);
        return;
      }
      block.setAttribute('data-dw', 'new');
    });
    body = parsed.root.innerHTML;
  } else if (current) {
    body = '<div style="white-space:pre-wrap">' + esc(current.text || '') + '</div>';
  }

  const base = monitor.url ? '<base href="' + esc(monitor.url) + '" target="_blank">' : '<base target="_blank">';
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    base +
    COPY_STYLES +
    '</head><body>' +
    (body || '<p style="color:#94a3b8">This version has no page copy saved.</p>') +
    '</body></html>'
  );
}

/* ---------------------------------------------------------------- watchlist */

// Optional v1.0.2 modules: each can be toggled on/off independently.
// Settings are loaded from the main process and persisted in monitors.json.
async function loadModuleSettings() {
  for (const name of ['domainLimit', 'checkLog', 'webhook', 'pagePool', 'concurrentChecker', 'notificationCenter']) {
    try {
      const result = await bridge.moduleGetSettings(name);
      if (result && result.ok) {
        state.modules = state.modules || {};
        state.modules[name] = {
          enabled: result.enabled,
          settings: result.settings,
        };
      }
    } catch (err) {
      // Module settings are optional; a failure must not block the app.
      console.error('Could not load settings for module ' + name + ':', err);
    }
  }
  renderNow();
}

async function toggleModule(name, enabled) {
  try {
    const current = (state.modules && state.modules[name]) || {};
    // Most modules store `{ enabled, ... }`. Webhook alerts store
    // `{ webhooks: { enabled, endpoints } }`, so merge `enabled` inside
    // `webhooks` instead of at the top level; otherwise the toggle can't
    // switch webhooks on/off and existing endpoints would be preserved.
    let payload;
    if (name === 'webhook') {
      const currentWebhooks = (current.settings && current.settings.webhooks) || {};
      payload = Object.assign({}, current.settings, {
        webhooks: Object.assign({}, currentWebhooks, { enabled }),
      });
    } else {
      payload = Object.assign({}, current.settings, { enabled });
    }
    const result = await bridge.moduleSetSettings(name, payload);
    if (result && result.ok) {
      state.modules = state.modules || {};
      state.modules[name] = { enabled: result.enabled, settings: result.settings };
      renderNow();
    }
  } catch (err) {
    console.error('Could not toggle module ' + name + ':', err);
  }
}

function renderModuleToggle(name, label, description) {
  const mod = (state.modules && state.modules[name]) || { enabled: false, settings: {} };
  const enabled = !!mod.enabled;

  const wrap = el('div', 'module-toggle');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = enabled;
  checkbox.addEventListener('change', () => toggleModule(name, checkbox.checked));

  const info = el('div', 'module-info');
  info.append(el('strong', null, label), el('span', 'module-desc', description));

  const status = el('span', 'module-status', enabled ? 'on' : 'off');
  status.className = 'module-status ' + (enabled ? 'is-on' : 'is-off');

  wrap.append(checkbox, info, status);
  return wrap;
}

/* ---------------------------------------------------------------- watchlist */
// Rows are reused across state broadcasts. Only a row whose visible data
// changed is rebuilt, which keeps focus, hover and the page's paint work small
// when a check updates one monitor out of many.
const rowCache = new Map();
let renderFrame = 0;

function versionSignature(version) {
  if (!version) return null;
  // Do not put text, item titles or part text in the signature: those payloads
  // can be hundreds of KB. The stored hash changes whenever the extracted
  // content changes, and length/counts catch a rewritten legacy snapshot.
  return [
    version.at || 0,
    version.hash || '',
    String(version.text || '').length,
    (version.items || []).length,
    (version.parts || []).length,
  ];
}

// Only the fields monitorRow/previewDiff read belong here. Capture settings
// (settle, scroll, snapshot) and notification options do not affect the row.
function monitorRowSignature(monitor, checking) {
  const conditions = monitor.conditions || {};
  return JSON.stringify([
    monitor.name || '',
    monitor.url || '',
    monitor.selector || '',
    monitor.watchMode || '',
    monitor.extraSelectors || [],
    monitor.excludeSelectors || [],
    monitor.itemTitleSelector || '',
    monitor.itemPriceSelector || '',
    Number(monitor.intervalSec) || 0,
    !!monitor.paused,
    monitor.ignoreWords || [],
    [
      conditions.words || [],
      conditions.pattern || '',
      Number(conditions.minAddedChars) || 0,
    ],
    monitor.status || '',
    Number(monitor.changes) || 0,
    monitor.lastCheckAt || 0,
    monitor.nextCheckAt || 0,
    monitor.rebasedAt || 0,
    versionSignature(monitor.current),
    versionSignature(monitor.versions && monitor.versions[0]),
    (monitor.versions || []).length,
    checking ? 1 : 0,
    monitor.lastError || '',
  ]);
}

function reconcileRows(monitors) {
  const seen = new Set();
  const order = [];

  monitors.forEach((monitor) => {
    seen.add(monitor.id);
    const checking = (state.checking || []).indexOf(monitor.id) !== -1;
    const signature = monitorRowSignature(monitor, checking);
    let entry = rowCache.get(monitor.id);

    if (!entry || entry.signature !== signature) {
      if (entry && entry.node.parentNode === els.list) entry.node.remove();
      entry = { node: monitorRow(monitor), signature };
      rowCache.set(monitor.id, entry);
    }

    order.push(entry.node);
  });

  for (const [id, entry] of rowCache) {
    if (seen.has(id)) continue;
    if (entry.node.parentNode === els.list) entry.node.remove();
    rowCache.delete(id);
  }

  // Walk the target order and move only misplaced nodes. insertBefore keeps
  // nodes that are already in the right place untouched.
  let cursor = els.list.firstElementChild;
  order.forEach((node) => {
    if (node === cursor) {
      cursor = cursor.nextElementSibling;
      return;
    }
    els.list.insertBefore(node, cursor);
  });
}

/* ---------------------------------------------------------------- profiles */

function profileList() {
  return Array.isArray(state.profiles) ? state.profiles : [];
}

function findProfileByName(name) {
  const wanted = String(name || '').trim().toLowerCase();
  if (!wanted) return null;
  return profileList().find((profile) => String(profile.name || '').trim().toLowerCase() === wanted) || null;
}

function findProfileById(id) {
  return profileList().find((profile) => profile.id === id) || null;
}

function pickerTargetProfile() {
  const name = String(profileDraftName || '').trim();
  if (name) return findProfileByName(name);
  return findProfileById(selectedProfileId);
}

function pickerPrimaryLabel() {
  return pickerTargetProfile() ? 'Start' : 'Create';
}

function renderProfilePicker() {
  const root = els.profilePickerRoot;
  if (!root) return;

  // Capture focus + cursor because routine checks re-render while the picker is
  // open; typing a new profile name must not be interrupted by a state update.
  const active = document.activeElement;
  const restoreInputFocus = !!active && active.id === 'profileNameInput';
  const selectionStart = restoreInputFocus ? active.selectionStart : null;
  const selectionEnd = restoreInputFocus ? active.selectionEnd : null;

  root.hidden = !profilePickerOpen;
  root.innerHTML = '';
  if (!profilePickerOpen) return;

  const overlay = el('div', 'profile-picker-overlay');
  const panel = el('section', 'profile-picker-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'profilePickerTitle');

  const heading = el('h2', null, 'Choose profile');
  heading.id = 'profilePickerTitle';
  panel.append(heading, el('p', 'profile-picker-subtitle', 'Create a named workspace or switch to an existing profile. Only one profile runs at a time.'));

  const form = el('form', 'profile-picker-form');
  form.noValidate = true;

  const nameLabel = el('label', 'profile-name-label', 'Profile name');
  nameLabel.htmlFor = 'profileNameInput';
  const nameInput = document.createElement('input');
  nameInput.id = 'profileNameInput';
  nameInput.type = 'text';
  nameInput.value = profileDraftName;
  nameInput.placeholder = 'e.g. Walmart';
  nameInput.maxLength = 80;
  nameInput.autocomplete = 'off';
  nameInput.addEventListener('input', () => {
    profileDraftName = nameInput.value;
    profileError = '';
    const primary = document.getElementById('profilePrimary');
    if (primary) primary.textContent = pickerPrimaryLabel();
    const errorNode = document.getElementById('profilePickerError');
    if (errorNode) errorNode.textContent = '';
  });
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.activeProfileId) {
      event.preventDefault();
      closeProfilePicker();
    }
  });

  form.append(nameLabel, nameInput);

  const profiles = profileList();
  const list = el('div', 'profile-list');
  list.setAttribute('role', 'radiogroup');
  list.setAttribute('aria-label', 'Existing profiles');
  if (profiles.length === 0) {
    list.append(el('p', 'profile-list-empty', 'No profiles yet. Type a name to create your first.'));
  } else {
    profiles.forEach((profile) => {
      const row = el('label', 'profile-option' + (profile.active ? ' is-active-profile' : ''));
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'driftwatch-profile';
      radio.value = profile.id;
      radio.checked = selectedProfileId === profile.id && !String(profileDraftName || '').trim();
      radio.addEventListener('change', () => {
        selectedProfileId = profile.id;
        profileDraftName = '';
        nameInput.value = '';
        profileError = '';
        renderProfilePicker();
      });
      const text = el('span', 'profile-option-text');
      text.append(el('strong', null, profile.name || 'Profile'));
      const count = Number(profile.monitorCount) || 0;
      text.append(el('span', 'profile-option-meta', (count === 1 ? '1 monitor' : count + ' monitors') + (profile.active ? ' · currently active' : '')));
      row.append(radio, text);
      list.append(row);
    });
  }
  form.append(list);

  const error = el('p', 'profile-picker-error', profileError);
  error.id = 'profilePickerError';
  error.setAttribute('role', 'alert');
  form.append(error);

  const actions = el('div', 'profile-picker-actions');
  const back = el('button', 'btn btn-ghost', 'Back');
  back.type = 'button';
  back.disabled = !state.activeProfileId || profileBusy;
  back.title = state.activeProfileId ? 'Return to your currently active profile' : 'Create or open a profile first';
  back.addEventListener('click', closeProfilePicker);

  const primary = el('button', 'btn btn-primary', pickerPrimaryLabel());
  primary.id = 'profilePrimary';
  primary.type = 'submit';
  primary.disabled = profileBusy;
  actions.append(back, primary);
  form.append(actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitProfilePicker();
  });

  panel.append(form);
  overlay.append(panel);
  root.append(overlay);

  if (restoreInputFocus) {
    nameInput.focus();
    if (selectionStart !== null && selectionEnd !== null) nameInput.setSelectionRange(selectionStart, selectionEnd);
  }
}

async function submitProfilePicker() {
  if (profileBusy) return;
  const name = String(profileDraftName || '').trim();
  const matching = findProfileByName(name);
  const selected = findProfileById(selectedProfileId);

  if (name && name.length > 80) {
    profileError = 'Profile name must be 80 characters or fewer.';
    renderProfilePicker();
    return;
  }

  let request;
  if (matching) request = { type: 'switch', id: matching.id };
  else if (name) request = { type: 'create', name };
  else if (selected) request = { type: 'switch', id: selected.id };
  else request = null;

  if (!request) {
    profileError = 'Type a profile name or choose an existing profile.';
    renderProfilePicker();
    return;
  }
  if (typeof bridge.profileCreate !== 'function' || typeof bridge.profileSwitch !== 'function') {
    profileError = 'Profiles are not available in this window.';
    renderProfilePicker();
    return;
  }

  profileBusy = true;
  profileError = '';
  renderProfilePicker();
  let result;
  try {
    result = request.type === 'create'
      ? await bridge.profileCreate(request.name)
      : await bridge.profileSwitch(request.id);
  } catch (err) {
    result = { ok: false, error: err && err.message ? String(err.message) : String(err || 'Could not open profile.') };
  }
  profileBusy = false;

  if (result && result.ok) {
    profilePickerOpen = false;
    profileDraftName = '';
    selectedProfileId = state.activeProfileId || null;
    profileError = '';
  } else {
    profileError = (result && result.error) || 'Could not open profile.';
  }
  renderNow();
}

function openProfilePicker() {
  profilePickerOpen = true;
  profileDraftName = '';
  profileError = '';
  profileBusy = false;
  selectedProfileId = state.activeProfileId || null;
  renderNow();
  const input = document.getElementById('profileNameInput');
  if (input) input.focus();
}

function closeProfilePicker() {
  if (!state.activeProfileId || profileBusy) return;
  profilePickerOpen = false;
  profileDraftName = '';
  profileError = '';
  renderNow();
}

function renderExperimentalProfiles() {
  // Explicitly reserve, but disable, multi-profile operation. No setting value
  // or scheduler path can turn this on in v1.0.4; only one profile is active.
  const wrap = el('div', 'experimental-settings');
  wrap.append(el('h4', null, 'Experimental'));

  const row = el('div', 'future-method experimental-option');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.disabled = true;
  checkbox.checked = false;
  checkbox.setAttribute('aria-disabled', 'true');

  const info = el('div', 'future-info');
  info.append(el('span', 'future-label', 'Run multiple profiles at once'));
  info.append(el('span', 'future-desc', 'Unavailable — only one profile can be active at a time.'));
  const badge = el('span', 'future-badge', 'unavailable');
  row.append(checkbox, info, badge);
  wrap.append(row);
  return wrap;
}

function render() {
  const monitors = state.monitors || [];
  const activeProfileName = String(state.activeProfileName || '');
  const title = 'Driftwatch' + (activeProfileName ? ' — ' + activeProfileName : '');
  if (document.title !== title) document.title = title;
  const brandTitle = document.querySelector('.brand-text h1');
  if (brandTitle && brandTitle.textContent !== title) brandTitle.textContent = title;
  if (els.profilesBtn) {
    const profileLabel = activeProfileName ? 'Profiles · ' + activeProfileName : 'Profiles';
    if (els.profilesBtn.textContent !== profileLabel) els.profilesBtn.textContent = profileLabel;
    els.profilesBtn.title = activeProfileName ? 'Switch or create profile (active: ' + activeProfileName + ')' : 'Create or open a profile';
  }

  els.banner.hidden = !state.pausedAll;
  els.empty.hidden = monitors.length > 0;
  els.list.hidden = monitors.length === 0;
  reconcileRows(monitors);

  const totalChanges = monitors.reduce((sum, m) => sum + (m.changes || 0), 0);
  const running = monitors.filter((m) => !m.paused).length;
  const summary =
    monitors.length === 0
      ? ''
      : monitors.length + (monitors.length === 1 ? ' monitor' : ' monitors') +
        ' · ' + running + ' on' + ' · ' + totalChanges + (totalChanges === 1 ? ' change' : ' changes') + ' recorded';

  if (els.summary.textContent !== summary) els.summary.textContent = summary;

  // Optional module settings panel: toggles for domain rate limiting, check
  // log, webhook alerts, and v1.0.3 modules (page pool, concurrent checker,
  // notification center). Each module defaults to disabled.
  const modules = state.modules || {};
  const panel = els.list.parentNode.querySelector('.module-settings-panel');
  if (panel) {
    panel.innerHTML = '';
    panel.append(
      el('h3', null, 'Optional modules'),
      renderModuleToggle('domainLimit', 'Domain rate limiting', 'Space out checks to the same host so you do not hammer a single site.'),
      renderModuleToggle('checkLog', 'Check log / health', 'Keep a ring buffer of check results (ok/error/duration) for diagnostics.'),
      renderModuleToggle('webhook', 'Webhook alerts', 'POST change and error previews to URLs you configure.'),
      renderModuleToggle('pagePool', 'Background page pool', 'Keeps up to N hidden browsers warm so pages open instantly on notification.'),
      renderModuleToggle('concurrentChecker', 'Concurrent checking', 'Run up to N monitor checks at the same time instead of one at a time.'),
      renderConcurrencySettings(), // slider: 1-10 pages at once, default 3
      renderNotificationSettings(), // sound + taskbar + openPage + coming-soon placeholders
      renderFutureNotificationMethods(),
      renderExperimentalProfiles()
    );
  }
  renderProfilePicker();
}

function renderNotificationSettings() {
  // Notification delivery method toggles (sound / taskbar / openPage). These
  // are shown when notificationCenter is enabled. Future methods are greyed
  // out as placeholders for v1.0.4+.
  const mod = (state.modules && state.modules.notificationCenter) || { enabled: false, settings: {} };
  const settings = mod.settings || {};
  const sound = settings.sound !== false;
  const taskbar = settings.taskbar !== false;
  const openPage = settings.openPage === true;

  const wrap = el('div', 'notification-settings');
  wrap.append(el('h4', null, 'Notification delivery'));

  wrap.append(renderNotifyToggle('sound', 'Sound (system beep)', sound, 'sound'));
  wrap.append(renderNotifyToggle('taskbar', 'Taskbar notification', taskbar, 'taskbar'));
  wrap.append(renderNotifyToggle('openPage', 'Open web page on change', openPage, 'openPage', 'Bring the warmed page to the front instantly'));

  return wrap;
}

function renderNotifyToggle(name, label, checked, settingKey, desc) {
  const wrap = el('div', 'notify-toggle');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = checked;
  checkbox.addEventListener('change', () => toggleNotifySetting(settingKey, checkbox.checked));

  const info = el('div', 'notify-info');
  info.append(el('strong', null, label));
  if (desc) info.append(el('span', 'notify-desc', desc));

  wrap.append(checkbox, info);
  return wrap;
}

async function toggleNotifySetting(key, value) {
  try {
    const result = await bridge.moduleSetSettings('notificationCenter', Object.assign({}, (state.modules && state.modules.notificationCenter && state.modules.notificationCenter.settings) || {}, { [key]: value }));
    if (result && result.ok) {
      state.modules = state.modules || {};
      state.modules.notificationCenter = { enabled: result.enabled, settings: result.settings };
      renderNow();
    }
  } catch (err) {
    console.error('Could not toggle notification setting ' + key + ':', err);
  }
}

function renderConcurrencySettings() {
  // Concurrency slider: 1-10 background pages checked at the same time.
  // Default 3. Staggered 100-300ms apart so they don't all hit the network
  // simultaneously.
  const mod = (state.modules && state.modules.concurrentChecker) || { enabled: false, settings: {} };
  const settings = mod.settings || {};
  const concurrency = settings.concurrency || 3;

  const wrap = el('div', 'concurrency-settings');
  wrap.append(el('h4', null, 'Concurrent checking'));

  const labelWrap = el('div', 'concurrency-label');
  labelWrap.append(el('strong', null, 'Background pages at once'));
  const valueSpan = el('span', 'concurrency-value', String(concurrency));
  labelWrap.append(valueSpan);

  const input = document.createElement('input');
  input.type = 'range';
  input.min = '1';
  input.max = '10';
  input.value = String(concurrency);
  input.addEventListener('input', (e) => {
    valueSpan.textContent = e.target.value;
  });
  input.addEventListener('change', (e) => toggleConcurrency(Number(e.target.value)));

  wrap.append(labelWrap, input);

  const desc = el('div', 'concurrency-desc', 'Each background page checks one monitor. Pages start 100-300ms apart to avoid hammering a single site.');
  wrap.append(desc);

  return wrap;
}

async function toggleConcurrency(value) {
  try {
    const result = await bridge.moduleSetSettings('concurrentChecker', Object.assign({}, (state.modules && state.modules.concurrentChecker && state.modules.concurrentChecker.settings) || {}, { concurrency: value }));
    if (result && result.ok) {
      state.modules = state.modules || {};
      state.modules.concurrentChecker = { enabled: result.enabled, settings: result.settings };
      renderNow();
    }
  } catch (err) {
    console.error('Could not set concurrency:', err);
  }
}

function renderFutureNotificationMethods() {
  // Greyed-out placeholder options for future notification methods. These are
  // intentionally NOT functional in v1.0.4; reserved notification channels are
  // separate from the shipped v1.0.4 profile feature.
  const methods = ['telegram', 'android', 'sms', 'whatsapp', 'discord'];
  const wrap = el('div', 'future-methods');
  wrap.append(el('h4', null, 'Coming soon'));

  methods.forEach((method) => {
    const wrap2 = el('div', 'future-method');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.disabled = true;
    checkbox.checked = false;

    const info = el('div', 'future-info');
    info.append(el('span', 'future-label', capitalize(method)), el('span', 'future-desc', 'Not yet implemented — placeholder only'));

    const badge = el('span', 'future-badge', 'unavailable');

    wrap2.append(checkbox, info, badge);
    wrap.append(wrap2);
  });

  return wrap;
}

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function paintState() {
  render();
  // The history dialog keeps its own change check, so this is cheap when the
  // update did not touch the open monitor.
  if (historyRefresh) historyRefresh();
}

function scheduleRender() {
  if (renderFrame) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = 0;
    paintState();
  });
}

function renderNow() {
  if (renderFrame) {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
  }
  paintState();
}


function addedItems(monitor) {
  const previousItems = (monitor.versions && monitor.versions[0] && monitor.versions[0].items) || [];
  const currentItems = (monitor.current && monitor.current.items) || [];
  const known = new Set(previousItems.map((entry) => entry && entry.key));
  return currentItems.filter((entry) => entry && !known.has(entry.key));
}

function changedItems(monitor) {
  const currentItems = (monitor.current && monitor.current.items) || [];
  const previousItems = (monitor.versions && monitor.versions[0] && monitor.versions[0].items) || [];
  const before = new Map(previousItems.map((entry) => [entry && entry.key, entry]));

  return currentItems
    .map((item) => {
      const old = item && before.get(item.key);
      if (!old) return null;
      const price = String(item.price || '').trim();
      const oldPrice = String(old.price || '').trim();
      return price && oldPrice && price !== oldPrice
        ? { title: item.title, price: price, oldPrice: oldPrice }
        : null;
    })
    .filter(Boolean);
}

function removedItems(monitor) {
  const previousItems = (monitor.versions && monitor.versions[0] && monitor.versions[0].items) || [];
  const currentItems = (monitor.current && monitor.current.items) || [];
  const currentKeys = new Set(currentItems.map((entry) => entry && entry.key));
  return previousItems.filter((entry) => entry && entry.key && !currentKeys.has(entry.key));
}

function additionsBetween(previous, current) {
  const ops = window.DiffText.diffWords(String(previous || '').slice(0, 4000), String(current || '').slice(0, 4000));
  return ops
    .filter((op) => op.t === 'ins')
    .map((op) => op.v.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ');
}

// Additions per labelled part, so the row can say which section changed instead
// of showing one anonymous word diff.
function partAdditions(monitor) {
  const parts = (monitor.current && monitor.current.parts) || [];
  if (parts.length < 2 || !parts.some((part) => part && part.label)) return [];

  const previous = (monitor.versions && monitor.versions[0] && monitor.versions[0].parts) || [];
  return parts
    .map((part, index) => {
      if (!part) return null;
      const old =
        previous.find((entry) => entry && entry.label === part.label) ||
        (previous.length === parts.length ? previous[index] : null);
      const added = old ? additionsBetween(old.text, part.text) : String(part.text || '');
      return added ? { label: part.label, added: added } : null;
    })
    .filter(Boolean);
}

function previewDiff(monitor, node) {
  if (monitor.status === 'error' && monitor.lastError) {
    node.classList.add('is-error');
    node.textContent = monitor.lastError;
    return;
  }
  if (!monitor.current) {
    node.classList.add('is-muted');
    node.textContent = (state.checking || []).includes(monitor.id) ? 'Reading this page…' : 'Waiting for the first check…';
    return;
  }

  // Versions from before the selection was edited describe something else and
  // must not be diffed against the new subject.
  const previousVersion =
    monitor.versions && monitor.versions[0] && (!monitor.rebasedAt || monitor.versions[0].at >= monitor.rebasedAt)
      ? monitor.versions[0]
      : null;

  if (!previousVersion) {
    if (monitor.rebasedAt) node.classList.add('is-muted');
    node.textContent = shorten(monitor.current.text, 260) || 'Waiting for the first check…';
    return;
  }

  if (monitor.watchMode === 'items') {
    const added = addedItems(monitor);
    const moved = changedItems(monitor);
    const removed = removedItems(monitor);
    const appendItemChanges = (entries, tag, className, format, moreLabel) => {
      if (!entries.length) return;
      const line = el('div', 'item-line');
      line.append(el('span', 'item-tag' + (className ? ' ' + className : ''), tag), el('span', null, format(entries[0])));
      if (entries.length > 1) line.append(el('span', 'item-more', '+' + (entries.length - 1) + ' more ' + moreLabel));
      node.append(line);
    };
    if (added.length || moved.length || removed.length) {
      node.classList.add('is-item-diff');
      appendItemChanges(added, 'NEW', '', (entry) => shorten(entry.title, 90) + (entry.price ? ' — ' + entry.price : ''), 'new');
      appendItemChanges(moved, 'PRICE', 'changed', (entry) => shorten(entry.title, 80) + ' — ' + entry.price + ' (was ' + entry.oldPrice + ')', 'changed');
      appendItemChanges(removed, 'REMOVED', 'removed', (entry) => shorten(entry.title, 90) + (entry.price ? ' — ' + entry.price : ''), 'removed');
      return;
    }
  }

  const attributed = partAdditions(monitor);
  if (attributed.length) {
    attributed.slice(0, 3).forEach((entry) => {
      const line = el('div', 'item-line');
      line.append(el('span', 'part-tag', entry.label || 'Part'), el('span', 'add', shorten(entry.added, 140)));
      node.append(line);
    });
    return;
  }

  const previous = previousVersion.text;
  const ops = window.DiffText.diffWords(previous.slice(0, 4000), monitor.current.text.slice(0, 4000));
  let shown = 0;

  ops.forEach((op) => {
    if (op.t === 'del') return; // additions only
    if (op.t === 'ins') {
      const chunk = op.v.replace(/\s+/g, ' ').trim();
      if (!chunk) return;
      node.append(el('span', 'add', chunk), document.createTextNode(' '));
      shown++;
      return;
    }
    const text = op.v.replace(/\s+/g, ' ');
    if (text.trim()) {
      node.append(document.createTextNode(text.length > 240 ? text.slice(0, 240) + '…' : text));
      shown++;
    }
  });

  if (!shown) node.textContent = shorten(monitor.current.text, 160);
}

function monitorRow(monitor) {
  const checking = (state.checking || []).includes(monitor.id);
  const status = checking ? 'checking' : monitor.paused ? 'paused' : monitor.status || 'pending';

  const row = el('article', 'row');
  row.dataset.status = status;

  const toggleWrap = el('label', 'switch');
  toggleWrap.title = monitor.paused ? 'Turn monitoring on' : 'Turn monitoring off';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = !monitor.paused;
  toggle.setAttribute('aria-label', 'Monitor ' + monitor.name);
  toggle.addEventListener('change', () => bridge.updateMonitor(monitor.id, { paused: !toggle.checked }));
  toggleWrap.append(toggle, el('span', 'track'));

  const main = el('div', 'row-main');

  const name = el('button', 'row-name');
  name.type = 'button';
  name.title = 'Open ' + monitor.url;
  name.append(el('span', null, monitor.name || 'Untitled monitor'), el('span', 'ext', '↗'));
  name.addEventListener('click', () => bridge.openExternal(monitor.url));

  const preview = el('div', 'row-preview');
  preview.title = 'Open the change history';
  previewDiff(monitor, preview);
  preview.addEventListener('click', () => openHistory(monitor.id));

  const meta = el('div', 'row-meta');
  meta.append(el('span', 'host', prettyUrl(monitor.url)));
  if (monitor.selector) {
    const selector = el('code', 'selector', monitor.selector);
    selector.title = monitor.watchMode === 'items' ? 'Each match is one item' : 'Watching only this CSS selector';
    meta.append(selector);
  }
  if (monitor.watchMode === 'items') {
    meta.append(el('span', 'filter-chip', 'items'));
  }
  if (monitor.watchMode !== 'items' && monitor.extraSelectors && monitor.extraSelectors.length) {
    const chip = el('span', 'changes-chip parts-chip', '+' + monitor.extraSelectors.length + ' more part' + (monitor.extraSelectors.length === 1 ? '' : 's'));
    chip.title = 'Also watching: ' + monitor.extraSelectors.join(', ');
    meta.append(chip);
  }
  if (monitor.excludeSelectors && monitor.excludeSelectors.length) {
    const chip = el('span', 'ignore-chip', monitor.excludeSelectors.length + ' excluded');
    chip.title = 'Never watched: ' + monitor.excludeSelectors.join(', ');
    meta.append(chip);
  }
  const checked = el('span', null, monitor.lastCheckAt ? 'checked ' + fmtRel(monitor.lastCheckAt) : 'not checked yet');
  checked.dataset.rel = String(monitor.lastCheckAt || '');
  meta.append(checked);
  if (!monitor.paused) {
    const next = el('span', null, fmtNext(monitor.nextCheckAt));
    next.dataset.next = String(monitor.nextCheckAt || '');
    meta.append(next);
  }
  if (monitor.changes > 0) {
    meta.append(el('span', 'changes-chip', monitor.changes + (monitor.changes === 1 ? ' change' : ' changes')));
  }
  if (monitor.ignoreWords && monitor.ignoreWords.length) {
    const chip = el('span', 'ignore-chip', 'ignoring ' + monitor.ignoreWords.length);
    chip.title = 'Ignored: ' + monitor.ignoreWords.join(', ');
    meta.append(chip);
  }

  const conditions = monitor.conditions || {};
  const hasRules =
    (conditions.words && conditions.words.length) ||
    String(conditions.pattern || '').trim() ||
    Number(conditions.minAddedChars) > 0;
  if (hasRules) {
    const chip = el('span', 'filter-chip', 'alert rules');
    chip.title = 'Only notifies when the added text matches these rules';
    meta.append(chip);
  }

  main.append(name, preview, meta);

  const side = el('div', 'row-side');
  const interval = buildIntervalSelect(monitor, false);
  interval.className = 'row-interval';
  interval.title = 'How often to check this page';
  interval.addEventListener('change', () => bridge.updateMonitor(monitor.id, { intervalSec: Number(interval.value) }));

  const badge = el('span', 'badge ' + status, statusLabel(monitor, checking));

  const actions = el('div', 'row-actions');
  actions.append(
    button('History', 'link-btn', () => openHistory(monitor.id)),
    button('Edit', 'link-btn', () => {
      // The cached row intentionally ignores settings it does not display, so
      // hand the form the newest copy of the monitor rather than this closure.
      const latest = (state.monitors || []).find((entry) => entry.id === monitor.id) || monitor;
      window.DriftwatchForm.open(latest);
    }),
    button('Delete', 'link-btn danger', () => deleteMonitor(monitor))
  );

  side.append(interval, badge, actions);

  row.append(toggleWrap, main, side);
  return row;
}

function updateTimes() {
  document.querySelectorAll('[data-rel]').forEach((node) => {
    const ts = Number(node.dataset.rel);
    if (ts) node.textContent = 'checked ' + fmtRel(ts);
  });
  document.querySelectorAll('[data-next]').forEach((node) => {
    const ts = Number(node.dataset.next);
    if (ts) node.textContent = fmtNext(ts);
  });
}

function deleteMonitor(monitor) {
  const ok = window.confirm('Delete "' + monitor.name + '"? Its saved versions will be removed too.');
  if (ok) bridge.removeMonitor(monitor.id);
}

/* -------------------------------------------------------- community account */

function openCommunitySettings() {
  if (typeof bridge.communityGetAccount !== 'function') {
    showToast('Community sign-in requires the updated desktop application.');
    return;
  }

  const panel = el('section', 'modal community-account-modal');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'communityTitle');
  const header = el('div', 'modal-head');
  const headText = el('div', 'modal-head-text');
  const title = el('h2', null, 'Driftwatch Community');
  title.id = 'communityTitle';
  headText.append(title, el('p', 'sub', 'Connect an account to publish selected Walmart item monitors.'));
  const close = button('×', 'icon-btn', () => closeModal());
  close.setAttribute('aria-label', 'Close Community settings');
  close.title = 'Close';
  header.append(headText, close);

  const body = el('div', 'community-account-body');
  const serverLabel = el('label', 'community-field');
  serverLabel.append(el('strong', null, 'Community site address'));
  const serverInput = document.createElement('input');
  serverInput.type = 'url';
  serverInput.autocomplete = 'url';
  serverInput.placeholder = 'https://community.example.com';
  serverLabel.append(serverInput, el('small', null, 'Use the HTTPS site origin. Localhost is allowed for testing.'));
  const serverRow = el('div', 'community-server-row');
  const serverMessage = el('p', 'community-status', 'Not connected.');
  serverMessage.setAttribute('role', 'status');
  const saveServer = button('Save address', 'btn btn-ghost btn-sm', async () => {
    const result = await bridge.communitySetBaseUrl(serverInput.value.trim());
    if (!result || !result.ok) {
      serverMessage.textContent = (result && result.error) || 'Could not save the site address.';
      serverMessage.classList.add('is-error');
      return;
    }
    serverInput.value = result.baseUrl;
    serverMessage.classList.remove('is-error');
    serverMessage.textContent = result.baseUrl ? 'Site address saved.' : 'Community site address cleared.';
    await refreshAccount();
  });
  serverRow.append(saveServer);
  body.append(serverLabel, serverRow, serverMessage);

  const identity = el('div', 'community-identity');
  const loginForm = el('form', 'community-login-form');
  const identifierLabel = el('label', 'community-field');
  identifierLabel.append(el('strong', null, 'Username or email'));
  const identifier = document.createElement('input');
  identifier.type = 'text';
  identifier.autocomplete = 'username';
  identifier.required = true;
  identifier.maxLength = 254;
  identifierLabel.append(identifier);
  const passwordLabel = el('label', 'community-field');
  passwordLabel.append(el('strong', null, 'Password'));
  const password = document.createElement('input');
  password.type = 'password';
  password.autocomplete = 'current-password';
  password.required = true;
  password.maxLength = 128;
  passwordLabel.append(password);
  const rememberLabel = el('label', 'community-remember');
  const remember = document.createElement('input');
  remember.type = 'checkbox';
  rememberLabel.append(remember, el('span', null, 'Remember me on this device'));
  const loginButton = el('button', 'btn btn-primary', 'Sign in');
  loginButton.type = 'submit';
  const createAccount = button('Create an account on the Community site', 'btn btn-ghost btn-sm', async () => {
    const result = await bridge.communitySetBaseUrl(serverInput.value.trim());
    if (!result || !result.ok) {
      serverMessage.textContent = (result && result.error) || 'Save a valid site address first.';
      serverMessage.classList.add('is-error');
      return;
    }
    serverInput.value = result.baseUrl;
    const opened = await bridge.communityOpenSite();
    if (!opened || !opened.ok) {
      serverMessage.textContent = (opened && opened.error) || 'Could not open the site.';
      serverMessage.classList.add('is-error');
    }
  });
  const message = el('p', 'community-status', '');
  message.setAttribute('role', 'status');
  loginForm.append(identifierLabel, passwordLabel, rememberLabel, loginButton, createAccount, message);
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginButton.disabled = true;
    message.textContent = 'Signing in…';
    message.classList.remove('is-error');
    const baseResult = await bridge.communitySetBaseUrl(serverInput.value.trim());
    if (!baseResult || !baseResult.ok) {
      message.textContent = (baseResult && baseResult.error) || 'Save a valid site address first.';
      message.classList.add('is-error');
      loginButton.disabled = false;
      return;
    }
    serverInput.value = baseResult.baseUrl;
    const result = await bridge.communityLogin({
      identifier: identifier.value.trim(),
      password: password.value,
      rememberMe: remember.checked,
    });
    loginButton.disabled = false;
    if (!result || !result.ok) {
      message.textContent = (result && result.error) || 'Sign-in failed.';
      message.classList.add('is-error');
      return;
    }
    password.value = '';
    message.textContent = '';
    await refreshAccount();
  });

  const signedIn = el('div', 'community-signed-in');
  signedIn.hidden = true;
  const userLabel = el('strong', null, '');
  const statsLabel = el('span', null, '');
  const signOut = button('Sign out', 'btn btn-ghost btn-sm', async () => {
    signOut.disabled = true;
    const result = await bridge.communityLogout();
    signOut.disabled = false;
    if (!result || !result.ok) {
      serverMessage.textContent = (result && result.error) || 'Sign out failed.';
      serverMessage.classList.add('is-error');
      return;
    }
    await refreshAccount();
  });
  const openSite = button('Open Community website', 'btn btn-ghost btn-sm', () => bridge.communityOpenSite());
  signedIn.append(userLabel, statsLabel, openSite, signOut);
  identity.append(loginForm, signedIn);
  body.append(identity, el('p', 'community-security-note', 'With Remember me selected, your token is encrypted using operating-system secure storage. Otherwise it stays in memory for this app session only. Product sharing is separately opt-in on each item monitor.'));
  panel.append(header, body);
  showModal(panel);

  async function refreshAccount() {
    const result = await bridge.communityGetAccount();
    if (!panel.isConnected) return;
    serverInput.value = result && result.baseUrl ? result.baseUrl : serverInput.value;
    const connected = !!(result && result.connected && result.user);
    loginForm.hidden = connected;
    signedIn.hidden = !connected;
    if (connected) {
      userLabel.textContent = 'Connected as ' + result.user.username;
      const activeProducts = result.stats && Number(result.stats.activeProducts) || 0;
      statsLabel.textContent = activeProducts + (activeProducts === 1 ? ' public product' : ' public products');
      serverMessage.textContent = 'Account connected.';
      serverMessage.classList.remove('is-error');
    } else if (result && result.error) {
      serverMessage.textContent = result.error;
      serverMessage.classList.add('is-error');
    } else {
      serverMessage.textContent = serverInput.value ? 'Not signed in.' : 'Enter the Community site address first.';
      serverMessage.classList.remove('is-error');
    }
  }

  refreshAccount().catch((error) => {
    serverMessage.textContent = error && error.message ? error.message : 'Could not read Community account state.';
    serverMessage.classList.add('is-error');
  });
}

/* ------------------------------------------------------------------- modals */

function showModal(panel) {
  closeModal();
  // A new dialog can open while an old one is fading out. Remove the outgoing
  // overlay at once so its click target cannot sit over the new dialog.
  document.querySelectorAll('.overlay.is-closing').forEach((node) => node.remove());
  const overlay = el('div', 'overlay');
  if (panel.classList.contains('monitor-modal')) overlay.classList.add('is-monitor-form');
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) closeModal();
  });
  overlay.append(panel);
  els.modalRoot.append(overlay);
  document.body.classList.add('modal-open');
  activeOverlay = overlay;
  requestAnimationFrame(() => overlay.classList.add('in'));
}

function closeModal() {
  if (!activeOverlay) return;
  const overlay = activeOverlay;
  activeOverlay = null;
  historyRefresh = null;
  overlay.classList.remove('in');
  overlay.classList.add('is-closing');
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    if (overlay.isConnected) overlay.remove();
    // Keep the page scroll-locked until the last outgoing overlay is gone. If
    // a new dialog opened during the fade, its lock must survive this timeout.
    if (!activeOverlay && !document.querySelector('.overlay:not(.is-closing)')) {
      document.body.classList.remove('modal-open');
    }
  };
  const onEnd = (event) => {
    if (event.target !== overlay) return;
    overlay.removeEventListener('transitionend', onEnd);
    remove();
  };
  overlay.addEventListener('transitionend', onEnd);
  // The fallback covers a window that is minimized or has transitions disabled.
  setTimeout(remove, 260);
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeModal();
});

// The monitor form is its own script so it can evolve independently of the
// watchlist. It uses these two helpers for the shared overlay and focus lock.
window.DriftwatchUI = { open: showModal, close: closeModal };

/* ------------------------------------------------------------------ history */

function openHistory(id) {
  const original = state.monitors.find((m) => m.id === id);
  if (!original) return;

  // Archives are fetched only while this history is open (state broadcasts stay
  // small). Keeping this state per modal means a closed dialog's slow fetch can
  // never block or populate a later one.
  const historySnapshots = new Map();
  const historyTried = new Set();
  let historyHydrating = false;

  // Track the chosen copy by timestamp so new versions arriving during a check
  // cannot silently move the reader to a different snapshot.
  let selectedAt = null;
  let signature = '';
  let viewMode = 'snapshot';
  let showRemoved = false;
  let animatePane = false;
  const panel = el('div', 'modal history-modal snapshot-first');

  function monitorNow() {
    return state.monitors.find((m) => m.id === id) || original;
  }

  function versionsOf(monitor) {
    const versions = [];
    if (monitor.current) {
      versions.push({
        at: monitor.current.at,
        hash: monitor.current.hash,
        text: monitor.current.text,
        html: monitor.current.html,
        snapshot: monitor.current.snapshot || '',
        snapshotError: monitor.current.snapshotError || '',
        snapshotTruncated: !!monitor.current.snapshotTruncated,
        snapshotCssSkipped: !!monitor.current.snapshotCssSkipped,
        snapshotMode: monitor.current.snapshotMode || '',
      });
    }
    (monitor.versions || []).forEach((version) =>
      versions.push({
        at: version.at,
        hash: version.hash,
        text: version.text,
        html: version.html,
        snapshot: version.snapshot || '',
        snapshotError: version.snapshotError || '',
        snapshotTruncated: !!version.snapshotTruncated,
        snapshotCssSkipped: !!version.snapshotCssSkipped,
        snapshotMode: version.snapshotMode || '',
      })
    );
    // Lightweight broadcasts may truncate older text. Once history:get has
    // returned a copy, swap its full text in by version key so the rail, the
    // selected snapshot and the Changes diff all read the saved version.
    return versions.map((version) => fullVersion(version) || version);
  }

  function versionKey(version) {
    return version ? String(version.at || '') + '|' + String(version.hash || '') : '';
  }

  function fullVersion(version) {
    if (!version) return version;
    const saved = historySnapshots.get(versionKey(version));
    if (!saved) return version;
    // Archives are fetched once, but capture errors and trim flags can change
    // on a later check. Keep the fetched markup while taking the newest status
    // from the lightweight state broadcast.
    return Object.assign({}, saved, {
      snapshotError: version.snapshotError !== undefined ? version.snapshotError : saved.snapshotError,
      snapshotTruncated:
        version.snapshotTruncated !== undefined ? version.snapshotTruncated : saved.snapshotTruncated,
      snapshotCssSkipped:
        version.snapshotCssSkipped !== undefined ? version.snapshotCssSkipped : saved.snapshotCssSkipped,
      snapshotMode: version.snapshotMode || saved.snapshotMode,
    });
  }

  // Fetch every stored archive for the open monitor once, and fetch again when a
  // new copy appears while history stays open. Requests are keyed by snapshot
  // time so a legacy text-only copy is not fetched over and over.
  function loadHistory(monitor) {
    if (historyHydrating || !monitor) return;
    historyHydrating = true;
    bridge.getHistory(monitor.id)
      .then((result) => {
        historyHydrating = false;
        if (!panel.isConnected || !result || !result.ok) return;
        const remember = (version) => {
          if (!version) return;
          const key = versionKey(version);
          if (!key) return;
          historySnapshots.set(key, version);
          historyTried.add(key);
        };
        remember(result.current);
        (result.versions || []).forEach(remember);
        draw(true);
      })
      .catch(() => {
        historyHydrating = false;
        /* history still shows the text snapshots */
      });
  }

  function selectedIndex(versions) {
    if (!versions.length) return 0;
    if (selectedAt == null) return 0;
    const index = versions.findIndex((version) => version.at === selectedAt);
    return index >= 0 ? index : 0;
  }

  function buildHeader(monitor) {
    const head = el('header', 'modal-head');
    const text = el('div', 'modal-head-text');
    const sub = el('p', 'sub');
    sub.textContent =
      monitor.name +
      ' · ' + prettyUrl(monitor.url) +
      ' · every ' + fmtInterval(monitor.intervalSec) +
      (monitor.ignoreWords && monitor.ignoreWords.length ? ' · ignoring ' + monitor.ignoreWords.join(', ') : '') +
      (monitor.rebasedAt ? ' · watching changed ' + fmtRel(monitor.rebasedAt) : '');
    const title = el('div', 'head-line');
    const link = button('Open live page ↗', 'btn btn-ghost btn-sm', () => bridge.openExternal(monitor.url));
    title.append(el('h2', null, 'Page history'), link);

    const retention = el('div', 'history-retention');
    retention.title = 'Applies to every monitor. Older snapshots are removed automatically.';
    retention.append(el('span', 'retention-label', 'Keep history'));
    const options = el('div', 'retention-options');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', 'Keep history');
    const days = currentHistoryDays();
    HISTORY_DAYS.forEach((value) => {
      const active = value === days;
      const option = button(
        value + ' days',
        'retention-option' + (active ? ' is-active' : ''),
        () => chooseHistoryDays(value)
      );
      option.dataset.days = String(value);
      option.setAttribute('aria-pressed', active ? 'true' : 'false');
      option.title = 'Keep ' + value + ' days of snapshots';
      options.append(option);
    });
    retention.append(
      options,
      el('span', 'retention-note', 'Applies to every monitor. Older snapshots are removed automatically.')
    );

    text.append(title, sub, retention);

    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.title = 'Close';
    close.addEventListener('click', closeModal);
    head.append(text, close);
    return head;
  }

  function chooseHistoryDays(days) {
    const apply = (result) => {
      state = Object.assign({}, state, { historyDays: historyDaysFromResult(result, days) });
      if (panel.isConnected) draw(true);
    };

    try {
      if (!bridge.setHistoryDays) {
        apply(days);
        return;
      }
      const pending = bridge.setHistoryDays(days);
      if (pending && typeof pending.then === 'function') {
        pending.then(apply, () => apply(days));
      } else {
        apply(pending);
      }
    } catch (error) {
      // A failed preference write must not take the history dialog down.
      apply(days);
    }
  }

  function buildList(monitor, versions) {
    const rail = el('div', 'version-rail');
    const head = el('div', 'rail-head');
    head.append(
      el('strong', null, 'Snapshots'),
      el('span', 'rail-count', versions.length + (versions.length === 1 ? ' copy' : ' copies'))
    );
    rail.append(head);

    const textOnly = versions.filter((version) => !(fullVersion(version) || {}).html).length;
    if (textOnly) {
      rail.append(
        el(
          'p',
          'rail-note',
          textOnly + (textOnly === 1 ? ' older copy is text only' : ' older copies are text only') + ' — markup was trimmed to protect storage.'
        )
      );
    }

    const list = el('ol', 'versions');
    const activeIndex = selectedIndex(versions);
    versions.forEach((version, index) => {
      const item = el('li');
      const label = index === 0 ? 'Latest' : index === versions.length - 1 ? 'First capture' : 'Snapshot ' + (index + 1);
      const btn = el('button', 'version' + (index === activeIndex ? ' is-active' : ''));
      btn.type = 'button';
      btn.append(
        el('span', 'version-label', label),
        el('span', 'version-time', fmtDateTime(version.at)),
        el('span', 'version-preview', shorten(version.text, 70) || '(empty)')
      );
      const saved = fullVersion(version) || {};
      if (!saved.html) btn.append(el('span', 'version-textonly', 'text only'));
      btn.addEventListener('click', () => {
        selectedAt = version.at;
        draw(true);
      });
      item.append(btn);
      list.append(item);
    });

    rail.append(list);
    return rail;
  }

  function tabButton(label, mode) {
    const node = el('button', 'tab' + (viewMode === mode ? ' is-active' : ''), label);
    node.type = 'button';
    node.addEventListener('click', () => {
      if (viewMode === mode) return;
      viewMode = mode;
      animatePane = true;
      draw(true);
    });
    return node;
  }

  function move(delta) {
    const versions = versionsOf(monitorNow());
    if (!versions.length) return;
    const current = selectedIndex(versions);
    const next = Math.max(0, Math.min(versions.length - 1, current + delta));
    if (next === current) return;
    selectedAt = versions[next].at;
    draw(true);
  }

  function snapButton(label, title, enabled, onClick) {
    const btn = el('button', 'snap-btn', label);
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = !enabled;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function buildSnapshot(monitor, versions) {
    const index = selectedIndex(versions);
    const current = fullVersion(versions[index]);
    const older = versions[index + 1] ? fullVersion(versions[index + 1]) : undefined;
    const hasMarkup = !!(current.html && current.html.trim());
    const hasFullSnapshot = !!(current.snapshot && current.snapshot.trim());
    // Each copy records its own capture mode. Before its archive arrives the
    // mode is still known; a failed full-page capture falls back to the watched
    // part once its markup hydrates instead of claiming a full page exists.
    const fullPage = hasFullSnapshot || (current.snapshotMode === 'full' && !hasMarkup);

    const bar = el('div', 'snap-bar');
    const nav = el('div', 'snap-nav');
    nav.append(
      snapButton('‹', 'Newer snapshot (←)', index > 0, () => move(-1)),
      snapButton('›', 'Older snapshot (→)', index < versions.length - 1, () => move(1))
    );

    const meta = el('div', 'snap-meta');
    meta.append(
      el('strong', 'snap-position', 'Snapshot ' + (index + 1) + ' of ' + versions.length),
      el('span', 'snap-date', fmtDateTime(current.at))
    );

    const mode = el(
      'span',
      'snap-mode' + (fullPage ? ' is-full' : ''),
      fullPage ? 'Full page' + (current.snapshotTruncated ? ' · trimmed' : '') : 'Watched part'
    );
    mode.title = current.snapshotCssSkipped ? 'Some page styles were too large to archive' : '';
    bar.append(meta, mode, nav);

    // A snapshot is a real, scrollable page. Links become popups and the main
    // window sends those to the system browser instead of navigating the app.
    const frame = document.createElement('iframe');
    frame.className = 'page-copy snapshot-frame';
    frame.title = 'Page snapshot from ' + fmtDateTime(current.at);
    frame.setAttribute('sandbox', 'allow-popups allow-same-origin');
    frame.srcdoc = hasFullSnapshot ? current.snapshot : buildPageCopy(monitor, current, older);

    // A failed newest capture can leave an older, healthy archive on screen.
    // Say so instead of letting the old page image look like a fresh success.
    const archiveError = current.snapshotError
      ? 'Latest page capture failed: ' + shorten(current.snapshotError, 110) +
        (hasFullSnapshot ? ' (showing an earlier page copy)' : '')
      : '';
    const cssNote = current.snapshotCssSkipped ? ' · Some page styles were too large to archive' : '';
    const tipText = archiveError ||
      (fullPage
        ? (current.snapshotTruncated
            ? 'Full-page snapshot (trimmed at 4 MB) · Links open in your browser · Page scripts are disabled for safety'
            : 'Full-page snapshot · Links open in your browser · Page scripts are disabled for safety') + cssNote
        : hasMarkup
          ? 'Snapshot of the watched content · Click links to open them in your browser' + cssNote
          : 'This older copy was saved before full markup retention, so its text is shown instead.');

    // allow-same-origin is safe here because the frame never gets allow-scripts;
    // it lets keyboard navigation work while the reader is inside the snapshot.
    frame.addEventListener('load', () => {
      try {
        frame.contentDocument.addEventListener('keydown', (event) => onKey(event));
      } catch (error) {
        /* frame not scriptable; toolbar navigation still works */
      }
    });

    const body = el('div', 'snapshot-body');
    body.append(bar, frame, el('span', 'snapshot-tip', tipText));
    return body;
  }

  function buildChanges(monitor, versions) {
    const index = selectedIndex(versions);
    // Read the hydrated copies: state broadcasts only carry a short text
    // preview for older snapshots, and a diff must compare the saved text.
    const current = fullVersion(versions[index]) || versions[index];
    const older = versions[index + 1] ? fullVersion(versions[index + 1]) : undefined;
    const wrap = el('div', 'changes-view');

    const head = el('div', 'pane-head-row');
    head.append(el('strong', null, older ? 'What changed' : 'Original copy'));

    if (older) {
      const limited = current.text.length > 30000 || older.text.length > 30000;
      const counts = window.DiffText.stats(
        window.DiffText.diffWords(older.text.slice(0, 30000), current.text.slice(0, 30000))
      );
      const stats = el('span', 'diff-stats');
      stats.append(el('span', 'stat-add', '+' + counts.added + ' added'));
      if (showRemoved) stats.append(el('span', 'stat-del', '−' + counts.removed + ' removed'));
      head.append(stats);
      if (limited) head.append(el('span', 'pane-note', 'first 30,000 characters'));
    }

    head.append(el('span', 'pane-note', older ? fmtDateTime(older.at) + ' → ' + fmtDateTime(current.at) : fmtDateTime(current.at)));

    const pre = el('pre', 'diff');
    if (older) {
      const ops = changeOps(older.text.slice(0, 30000), current.text.slice(0, 30000), showRemoved);
      for (const op of ops) {
        if (op.t === 'same') pre.append(document.createTextNode(op.v));
        else pre.append(el('span', op.t === 'ins' ? 'ins' : 'del', op.v));
      }
    } else {
      pre.textContent = current.text;
    }

    wrap.append(head, pre);
    return wrap;
  }

  function buildPane(monitor, versions) {
    const pane = el('div', 'pane snapshot-pane');
    const head = el('div', 'pane-head');
    const tabs = el('div', 'view-tabs');
    tabs.append(tabButton('Snapshot', 'snapshot'), tabButton('Changes', 'changes'));
    head.append(tabs);

    if (viewMode === 'changes') {
      const toggle = el('label', 'removed-toggle');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = showRemoved;
      checkbox.addEventListener('change', () => {
        showRemoved = checkbox.checked;
        draw(true);
      });
      toggle.append(checkbox, el('span', null, 'Show removed'));
      head.append(toggle);
    }

    pane.append(head, viewMode === 'snapshot' ? buildSnapshot(monitor, versions) : buildChanges(monitor, versions));
    return pane;
  }

  function draw(force) {
    const monitor = monitorNow();
    const versions = versionsOf(monitor);

    // A state broadcast (a check starting, a status update) must not reload the
    // snapshot under the reader and reset their scroll position.
    const nextSignature = [
      monitor.name,
      monitor.url,
      state.historyDays,
      versions.length,
      selectedIndex(versions),
      viewMode,
      showRemoved ? 'removed' : '',
      (monitor.current && monitor.current.snapshotError) || '',
      (monitor.current && monitor.current.snapshotTruncated ? 'trimmed' : ''),
      (monitor.current && monitor.current.snapshotCssSkipped ? 'css-limited' : ''),
      versions
        .map(
          (version) =>
            (version.at || 0) +
            ':' +
            (version.text || '').length +
            ':' +
            (version.html || '').length +
            ':' +
            (version.snapshotError || '') +
            ':' +
            (version.snapshotTruncated ? 't' : '') +
            ':' +
            (version.snapshotCssSkipped ? 'c' : '')
        )
        .join('|'),
    ].join('~');
    if (!force && nextSignature === signature && panel.isConnected) return;
    signature = nextSignature;


    const foot = el('footer', 'modal-foot');
    foot.append(button('Check now', 'btn btn-ghost', () => bridge.checkNow(id)));
    foot.append(el('span', 'spacer'), button('Close', 'btn', closeModal));

    panel.replaceChildren(buildHeader(monitor), el('div', 'history-grid'));
    panel.append(foot);
    const grid = panel.querySelector('.history-grid');
    if (versions.length > 0) {
      const list = buildList(monitor, versions);
      const pane = buildPane(monitor, versions);
      if (animatePane) {
        pane.classList.add('pane-enter');
        animatePane = false;
      }
      grid.append(list, pane);
    } else grid.append(el('p', 'pane-empty', 'No snapshot yet. Run a check to take the first copy.'));

    // Keep the selected copy visible in a long rail without jumping the pane.
    const active = grid.querySelector('.version.is-active');
    const railList = active && active.closest('.versions');
    if (active && railList) {
      const activeRect = active.getBoundingClientRect();
      const listRect = railList.getBoundingClientRect();
      if (activeRect.top < listRect.top) railList.scrollTop += activeRect.top - listRect.top - 8;
      else if (activeRect.bottom > listRect.bottom) railList.scrollTop += activeRect.bottom - listRect.bottom + 8;
    }

    // The selected copy's archive may not have arrived yet (or a check added a
    // new copy while this modal was open). Ask for it once per snapshot time.
    const selected = versions[selectedIndex(versions)];
    if (
      selected &&
      !historySnapshots.has(versionKey(selected)) &&
      !historyTried.has(versionKey(selected)) &&
      !historyHydrating
    ) {
      loadHistory(monitor);
    }
  }

  // Arrow keys walk the timeline while the history is open: ← newer, → older.
  function onKey(event) {
    if (!panel.isConnected) {
      document.removeEventListener('keydown', onKey, true);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      move(1);
    }
  }
  document.addEventListener('keydown', onKey, true);

  const refresh = () => draw();

  // Remove the key listener and the refresh hook as soon as the modal leaves
  // the document (close button, Escape, or clicking the backdrop). The modal is
  // nested inside #modalRoot, so the observer must watch the whole subtree.
  const closeWatcher = new MutationObserver(() => {
    if (panel.isConnected) return;
    document.removeEventListener('keydown', onKey, true);
    if (historyRefresh === refresh) historyRefresh = null;
    closeWatcher.disconnect();
  });
  closeWatcher.observe(document.body, { childList: true, subtree: true });

  showModal(panel);
  // showModal closes any previous modal, and closeModal clears historyRefresh,
  // so the refresh hook must be installed after it.
  historyRefresh = refresh;
  historySnapshots.clear();
  historyTried.clear();
  draw(true);
}

/* --------------------------------------------------------------------- boot */

function applyWindowChrome(next) {
  const maximized = !!(next && next.maximized);
  const fullScreen = !!(next && next.fullScreen);
  document.body.classList.toggle('is-maximized', maximized);
  document.body.classList.toggle('is-fullscreen', fullScreen);
  if (!els.winMax) return;
  const label = maximized ? 'Restore' : 'Maximize';
  els.winMax.title = label;
  els.winMax.setAttribute('aria-label', label);
  els.winMax.classList.toggle('is-maximized', maximized);
}

els.addBtn.addEventListener('click', () => {
  if (!state.activeProfileId) {
    openProfilePicker();
    return;
  }
  window.DriftwatchForm.open(null);
});
if (els.profilesBtn) els.profilesBtn.addEventListener('click', openProfilePicker);
if (els.communityBtn) els.communityBtn.addEventListener('click', openCommunitySettings);
els.resumeAll.addEventListener('click', () => bridge.setPausedAll(false));
if (els.winMin) els.winMin.addEventListener('click', () => bridge.windowMinimize());
if (els.winMax) els.winMax.addEventListener('click', () => bridge.windowToggleMaximize());
if (els.winClose) els.winClose.addEventListener('click', () => bridge.windowClose());
if (bridge.onWindowState) bridge.onWindowState(applyWindowChrome);
if (bridge.getWindowState) bridge.getWindowState().then(applyWindowChrome).catch(() => {});

els.empty.querySelectorAll('.sample').forEach((sample) => {
  sample.addEventListener('click', () =>
    window.DriftwatchForm.open(null, {
      url: sample.dataset.url,
      name: sample.dataset.name,
      selector: sample.dataset.selector || '',
      intervalSec: 300,
    })
  );
});

bridge.onState((next) => {
  state = next;
  renderNow();
});

bridge.onOpenMonitor((id) => openHistory(id));

bridge.getState().then((next) => {
  state = next;
  renderNow();
  loadModuleSettings();
});

setInterval(updateTimes, 1000);
