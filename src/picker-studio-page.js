// Driftwatch page studio. Injected into the picker window. It lives in a shadow
// root so the page's CSS cannot restyle it, and it does no hover work at all
// until a selection mode is turned on. Every pointer pass is one rAF tick and a
// selector is only built when something is actually clicked.
(function () {
  if (window.__driftwatchStudioActive) return;
  window.__driftwatchStudioActive = true;

  var options = window.__DRIFTWATCH_STUDIO_OPTIONS__ || {};
  var MAX_WATCH = 10;
  var MAX_IGNORE = 10;
  var WATCH_COLOR = '#0f9f6e';
  var WATCH_TINT = 'rgba(15, 159, 110, .13)';
  var IGNORE_COLOR = '#e5484d';
  var IGNORE_TINT = 'rgba(229, 72, 77, .12)';

  var mode = null;
  var lastMode = null;
  var done = false;
  var watch = [];
  var ignore = [];
  var hoverEl = null;
  var frameQueued = false;
  var selectionFrameQueued = false;
  var toastTimer = null;
  var trayCollapsed = false;
  var stats = {
    moveEvents: 0,
    hoverPaints: 0,
    selectorBuilds: 0,
    clicks: 0,
    addAttempts: 0,
    added: 0,
    removed: 0,
    rejected: 0,
    mode: null,
  };

  var host = document.createElement('div');
  host.setAttribute('data-dw-studio', '1');
  host.style.cssText =
    'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;' +
    'font-family:"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;';
  var root = host.attachShadow({ mode: 'open' });

  /* ---------------------------------------------------------------- styles */

  var STYLES = [
    '*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}',
    '.dw-top{position:fixed;top:0;left:0;right:0;height:46px;z-index:5;display:flex;align-items:center;gap:12px;',
    'padding:0 12px 0 16px;color:#e7ecf7;background:linear-gradient(180deg,#121b2e,#0f172a);',
    'border-bottom:1px solid rgba(255,255,255,.09);box-shadow:0 10px 30px rgba(15,23,42,.24);',
    '-webkit-app-region:drag;pointer-events:auto;user-select:none;font-size:12.5px}',
    '.dw-brand{display:flex;align-items:center;gap:8px;flex:none}',
    '.dw-logo{width:10px;height:10px;border-radius:3px;background:linear-gradient(145deg,#60a5fa,#6366f1);',
    'box-shadow:0 0 0 3px rgba(99,102,241,.18)}',
    '.dw-brand-name{font-weight:750;letter-spacing:-.01em;color:#fff}',
    '.dw-sep{width:1px;height:16px;background:rgba(255,255,255,.14);flex:none}',
    '.dw-page{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#9aa8c2;font-size:11.5px}',
    '.dw-top-spacer{flex:1}',
    '.dw-state{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;',
    'border:1px solid rgba(255,255,255,.13);background:rgba(255,255,255,.06);color:#cbd5e1;font-size:10.5px;',
    'font-weight:700;letter-spacing:.04em;text-transform:uppercase;flex:none}',
    '.dw-state::before{content:"";width:6px;height:6px;border-radius:50%;background:#94a3b8}',
    '.dw-state.is-watch::before{background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.16)}',
    '.dw-state.is-ignore::before{background:#f87171;box-shadow:0 0 0 3px rgba(248,113,113,.16)}',
    '.dw-top-btn{width:30px;height:30px;flex:none;display:grid;place-items:center;border:1px solid transparent;',
    'border-radius:8px;background:transparent;color:#9aa8c2;cursor:pointer;-webkit-app-region:no-drag;',
    'font:600 17px/1 "Segoe UI",system-ui,sans-serif;transition:background .13s,color .13s,border-color .13s}',
    '.dw-top-btn:hover{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.12);color:#fff}',
    '.dw-top-btn.dw-close:hover{background:rgba(229,72,77,.18);border-color:rgba(248,113,113,.38);color:#ffe4e4}',

    '.dw-dock{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:6;width:min(720px,calc(100vw - 24px));',
    'display:flex;flex-direction:column;gap:8px;padding:11px 12px 9px;border-radius:16px;border:1px solid rgba(255,255,255,.13);',
    'background:linear-gradient(180deg,#111a2d,#0c1323);color:#e2e8f0;',
    'box-shadow:0 24px 70px rgba(2,6,23,.5),inset 0 1px 0 rgba(255,255,255,.08);',
    'pointer-events:auto;font-size:12.5px;user-select:none}',
    '.dw-dock-row{display:flex;align-items:center;gap:8px;min-width:0}',
    '.dw-modes{display:flex;align-items:center;gap:3px;padding:3px;border-radius:11px;background:rgba(255,255,255,.06);',
    'border:1px solid rgba(255,255,255,.07);flex:none}',
    '.dw-mode{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border:0;border-radius:8px;',
    'background:transparent;color:#cbd5e1;font:650 12px/1 "Segoe UI",system-ui,sans-serif;cursor:pointer;white-space:nowrap;',
    'transition:background .13s,color .13s,box-shadow .13s}',
    '.dw-mode:hover{background:rgba(255,255,255,.08);color:#fff}',
    '.dw-mode.is-active[data-kind="watch"]{background:linear-gradient(180deg,#12b981,#0f9f6e);color:#fff;',
    'box-shadow:0 4px 14px rgba(16,185,129,.32),inset 0 1px 0 rgba(255,255,255,.24)}',
    '.dw-mode.is-active[data-kind="ignore"]{background:linear-gradient(180deg,#ef5358,#dc3d42);color:#fff;',
    'box-shadow:0 4px 14px rgba(229,72,77,.3),inset 0 1px 0 rgba(255,255,255,.22)}',
    '.dw-count{min-width:18px;height:18px;padding:0 5px;display:inline-grid;place-items:center;border-radius:999px;',
    'background:rgba(0,0,0,.2);color:inherit;font:700 10.5px/1 "Segoe UI",system-ui,sans-serif}',
    '.dw-count.is-zero{display:none}',
    '.dw-spacer{flex:1;min-width:4px}',
    '.dw-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:9px;',
    'border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.07);color:#dbe4f3;',
    'font:650 12px/1 "Segoe UI",system-ui,sans-serif;cursor:pointer;white-space:nowrap;',
    'transition:background .13s,border-color .13s,color .13s,transform .1s,opacity .13s}',
    '.dw-btn:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.22);color:#fff}',
    '.dw-btn:active{transform:scale(.97)}',
    '.dw-btn:disabled{opacity:.42;cursor:default;transform:none}',
    '.dw-pause.is-paused{color:#fcd34d;border-color:rgba(245,158,11,.35);background:rgba(245,158,11,.12)}',
    '.dw-apply{border-color:rgba(99,102,241,.5);background:linear-gradient(135deg,#4f46e5,#6366f1 55%,#7c3aed);',
    'color:#fff;box-shadow:0 5px 16px rgba(79,70,229,.34),inset 0 1px 0 rgba(255,255,255,.22);padding:0 15px}',
    '.dw-apply:hover{background:linear-gradient(135deg,#4338ca,#5b54ea 55%,#6d28d9);border-color:rgba(129,140,248,.7)}',
    '.dw-hint{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:0 2px;color:#8c9ab4;font-size:11px;line-height:1.45}',
    '.dw-hint strong{color:#cbd5e1;font-weight:650}',
    '.dw-hint kbd{display:inline-block;min-width:15px;padding:1px 4px;border-radius:4px;border:1px solid rgba(255,255,255,.16);',
    'background:rgba(255,255,255,.07);color:#dbe4f3;font:600 9.5px/1.4 "Segoe UI",system-ui,sans-serif;text-align:center}',

    '.dw-tray{position:fixed;top:60px;right:16px;z-index:4;width:292px;max-height:calc(100vh - 185px);display:flex;flex-direction:column;',
    'border-radius:14px;border:1px solid rgba(15,23,42,.1);background:#ffffff;color:#0f172a;',
    'box-shadow:0 20px 55px rgba(15,23,42,.24),0 2px 8px rgba(15,23,42,.08);',
    'pointer-events:auto;overflow:hidden;font-size:12px}',
    '.dw-tray.is-collapsed{width:auto;min-width:170px}',
    '.dw-tray.is-collapsed .dw-tray-body{display:none}',
    '.dw-tray-head{display:flex;align-items:center;gap:8px;padding:10px 10px 9px 12px;border-bottom:1px solid #eef1f7}',
    '.dw-tray-title{flex:1;font-weight:750;font-size:11.5px;letter-spacing:.02em;color:#334155}',
    '.dw-tray-toggle{width:24px;height:24px;display:grid;place-items:center;border:0;border-radius:7px;background:transparent;',
    'color:#94a3b8;cursor:pointer;font:600 13px/1 "Segoe UI",system-ui,sans-serif}',
    '.dw-tray-toggle:hover{background:#f1f5f9;color:#334155}',
    '.dw-tray-body{padding:6px 7px 10px;overflow:auto;overscroll-behavior:contain}',
    '.dw-group{padding:5px 0 3px}',
    '.dw-group-head{display:flex;align-items:center;gap:6px;padding:4px 6px 5px;font-size:9.5px;font-weight:800;',
    'letter-spacing:.09em;text-transform:uppercase;color:#94a3b8}',
    '.dw-group-head .dw-dot{width:7px;height:7px;border-radius:50%;background:#94a3b8}',
    '.dw-group[data-kind="watch"] .dw-dot{background:' + WATCH_COLOR + '}',
    '.dw-group[data-kind="ignore"] .dw-dot{background:' + IGNORE_COLOR + '}',
    '.dw-group-head .dw-group-count{margin-left:auto;height:17px;min-width:17px;padding:0 4px;display:grid;place-items:center;',
    'border-radius:999px;background:#f1f5f9;color:#64748b;font-size:9.5px;letter-spacing:0}',
    '.dw-clear{border:0;background:transparent;color:#94a3b8;font:600 9.5px/1 "Segoe UI",system-ui,sans-serif;cursor:pointer;padding:2px 3px}',
    '.dw-clear:hover{color:#b4232a}',
    '.dw-item{display:flex;align-items:flex-start;gap:7px;padding:6px 6px 6px 7px;border-radius:9px;cursor:pointer}',
    '.dw-item:hover{background:#f5f7fd}',
    '.dw-item-index{flex:none;width:17px;height:17px;margin-top:1px;display:grid;place-items:center;border-radius:5px;',
    'background:#eef2ff;color:#4338ca;font:750 9.5px/1 "Segoe UI",system-ui,sans-serif}',
    '.dw-item[data-kind="watch"] .dw-item-index{background:#e8f8f1;color:#047857}',
    '.dw-item[data-kind="ignore"] .dw-item-index{background:#fdeeee;color:#b4232a}',
    '.dw-item-main{flex:1;min-width:0}',
    '.dw-item-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:650;color:#334155}',
    '.dw-item-sel{display:block;margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    'font:500 10px/1.45 "Cascadia Code","Consolas",monospace;color:#7c8aa3}',
    '.dw-item-text{display:block;margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;color:#a0aec2}',
    '.dw-item-x{flex:none;width:21px;height:21px;display:grid;place-items:center;border:0;border-radius:6px;background:transparent;',
    'color:#94a3b8;cursor:pointer;font:600 13px/1 "Segoe UI",system-ui,sans-serif}',
    '.dw-item-x:hover{background:#fdeeee;color:#b4232a}',
    '.dw-similar{margin-top:3px;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:999px;',
    'border:1px solid #dbe4f7;background:#f8faff;color:#4f46e5;font:650 9.5px/1 "Segoe UI",system-ui,sans-serif;cursor:pointer}',
    '.dw-similar:hover{border-color:#c7d2fe;background:#eef2ff}',
    '.dw-similar.is-off{color:#94a3b8;border-color:#e7ecf5;background:#fafbfe}',
    '.dw-empty{padding:10px 8px;color:#9aa7bb;font-size:10.8px;line-height:1.5}',
    '.dw-empty strong{color:#64748b}',

    '.dw-hover{position:fixed;top:0;left:0;z-index:2;display:none;pointer-events:none;border:2px solid ' + WATCH_COLOR + ';',
    'border-radius:6px;background:' + WATCH_TINT + ';box-shadow:0 0 0 1px rgba(0,0,0,.05)}',
    '.dw-hover-tag{position:fixed;top:0;left:0;z-index:3;display:none;pointer-events:none;max-width:330px;overflow:hidden;',
    'text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:5px;background:' + WATCH_COLOR + ';color:#fff;',
    'font:650 10.5px/1.5 "Segoe UI",system-ui,sans-serif;box-shadow:0 3px 10px rgba(15,23,42,.24)}',
    '.dw-mark{position:fixed;top:0;left:0;pointer-events:none;border:2px solid ' + WATCH_COLOR + ';border-radius:6px;',
    'background:' + WATCH_TINT + ';box-sizing:border-box}',
    '.dw-mark[data-kind="ignore"]{border-color:' + IGNORE_COLOR + ';background:' + IGNORE_TINT + ';border-style:dashed}',
    '.dw-badge{position:fixed;top:0;left:0;pointer-events:none;width:19px;height:19px;border-radius:999px;background:' + WATCH_COLOR + ';',
    'color:#fff;text-align:center;font:750 10px/19px "Segoe UI",system-ui,sans-serif;box-shadow:0 2px 7px rgba(15,23,42,.35)}',
    '.dw-badge[data-kind="ignore"]{background:' + IGNORE_COLOR + '}',

    '.dw-toast{position:fixed;left:50%;bottom:112px;z-index:8;transform:translate(-50%,6px);max-width:min(480px,calc(100vw - 32px));',
    'padding:8px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(15,23,42,.96);color:#f1f5f9;',
    'font:600 11.5px/1.45 "Segoe UI",system-ui,sans-serif;box-shadow:0 12px 30px rgba(2,6,23,.35);opacity:0;',
    'pointer-events:none;transition:opacity .16s,transform .16s;text-align:center}',
    '.dw-toast.is-visible{opacity:1;transform:translate(-50%,0)}',

    '@media (max-width:760px){',
    '.dw-tray{width:232px;right:10px;top:56px;max-height:calc(100vh - 178px)}',
    '.dw-dock{bottom:10px;padding:9px 10px 8px}',
    '.dw-hint .dw-long{display:none}',
    '.dw-top{padding-left:12px}',
    '}',
    '@media (prefers-reduced-motion:reduce){.dw-btn,.dw-mode,.dw-top-btn,.dw-toast{transition:none}}',
  ].join('');

  try {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
  } catch (error) {
    var style = document.createElement('style');
    style.textContent = STYLES;
    root.appendChild(style);
  }

  /* ------------------------------------------------------------------- ui */

  function node(tagName, className, text) {
    var el = document.createElement(tagName);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function button(className, text, onClick) {
    var el = node('button', className, text);
    el.type = 'button';
    el.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      onClick(event);
    });
    return el;
  }

  var top = node('div', 'dw-top');
  top.setAttribute('data-dw-studio-top', '1');
  var brand = node('div', 'dw-brand');
  brand.append(node('span', 'dw-logo'), node('span', 'dw-brand-name', 'Driftwatch'));
  var pageLabel = node('span', 'dw-page', location.hostname || document.title || 'this page');
  var stateChip = node('span', 'dw-state', 'Browsing');
  var closeTop = button('dw-top-btn dw-close', '×', cancel);
  closeTop.title = 'Close without applying';
  closeTop.setAttribute('aria-label', 'Close without applying');
  top.append(brand, node('span', 'dw-sep'), pageLabel, node('span', 'dw-top-spacer'), stateChip, closeTop);

  var dock = node('div', 'dw-dock');
  dock.setAttribute('data-dw-studio-dock', '1');
  var dockRow = node('div', 'dw-dock-row');

  var modes = node('div', 'dw-modes');
  var watchCount = node('span', 'dw-count', '0');
  var ignoreCount = node('span', 'dw-count', '0');
  var watchBtn = button('dw-mode', '', function () { toggleMode('watch'); });
  watchBtn.setAttribute('data-dw-mode', 'watch');
  watchBtn.setAttribute('data-kind', 'watch');
  watchBtn.title = 'Watch parts (Alt+1)';
  watchBtn.append(node('span', null, 'Watch'), watchCount);
  var ignoreBtn = button('dw-mode', '', function () { toggleMode('ignore'); });
  ignoreBtn.setAttribute('data-dw-mode', 'ignore');
  ignoreBtn.setAttribute('data-kind', 'ignore');
  ignoreBtn.title = 'Never watch parts (Alt+2)';
  ignoreBtn.append(node('span', null, 'Never watch'), ignoreCount);
  modes.append(watchBtn, ignoreBtn);

  var pauseBtn = button('dw-btn dw-pause', 'Pause', togglePause);
  pauseBtn.setAttribute('data-dw-pause', '1');
  pauseBtn.title = 'Pause selecting to inspect the page';
  var applyBtn = button('dw-btn dw-apply', 'Apply', apply);
  applyBtn.setAttribute('data-dw-apply', '1');
  applyBtn.disabled = true;

  dockRow.append(modes, node('span', 'dw-spacer'), pauseBtn, applyBtn);

  var hint = node('div', 'dw-hint');
  var hintLead = node('span', null, 'Browsing');
  hintLead.setAttribute('data-dw-hint', '1');
  var hintTail = node('span', 'dw-long', 'Page clicks work normally until you choose Watch or Never watch.');
  hint.append(hintLead, hintTail);

  dock.append(dockRow, hint);

  var tray = node('div', 'dw-tray');
  tray.setAttribute('data-dw-tray', '1');
  var trayHead = node('div', 'dw-tray-head');
  var trayTitle = node('span', 'dw-tray-title', 'Your selection');
  var trayToggle = button('dw-tray-toggle', '▾', function () {
    trayCollapsed = !trayCollapsed;
    tray.classList.toggle('is-collapsed', trayCollapsed);
    trayToggle.textContent = trayCollapsed ? '▸' : '▾';
  });
  trayToggle.setAttribute('data-dw-tray-toggle', '1');
  trayHead.append(trayTitle, trayToggle);
  var trayBody = node('div', 'dw-tray-body');
  trayBody.setAttribute('data-dw-tray-body', '1');
  tray.append(trayHead, trayBody);

  var hoverBox = node('div', 'dw-hover');
  var hoverTag = node('div', 'dw-hover-tag');
  var toast = node('div', 'dw-toast');
  toast.setAttribute('data-dw-toast', '1');
  var overlayLayer = node('div', null);
  overlayLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:1';

  root.append(overlayLayer, hoverBox, hoverTag, top, tray, dock, toast);
  document.documentElement.appendChild(host);

  /* -------------------------------------------------------------- geometry */

  function place(el, rect) {
    el.style.width = rect.width + 'px';
    el.style.height = rect.height + 'px';
    el.style.transform = 'translate3d(' + rect.left + 'px,' + rect.top + 'px,0)';
  }

  function onScreen(rect) {
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  }

  function hideHover() {
    hoverBox.style.display = 'none';
    hoverTag.style.display = 'none';
  }

  function paintHover(el, kind) {
    var rect = el.getBoundingClientRect();
    if (!onScreen(rect)) {
      hideHover();
      return;
    }
    var color = kind === 'ignore' ? IGNORE_COLOR : WATCH_COLOR;
    var tint = kind === 'ignore' ? IGNORE_TINT : WATCH_TINT;
    hoverBox.style.borderColor = color;
    hoverBox.style.background = tint;
    hoverTag.style.background = color;
    place(hoverBox, rect);
    hoverBox.style.display = 'block';
    hoverTag.textContent = labelOf(el);
    // Leave room for a numbered selection badge above the same element.
    var tagTop = rect.top - 31;
    if (tagTop < 50) tagTop = Math.min(window.innerHeight - 26, rect.top + rect.height + 4);
    hoverTag.style.transform =
      'translate3d(' + Math.max(2, Math.min(rect.left, window.innerWidth - 200)) + 'px,' + Math.max(2, tagTop) + 'px,0)';
    hoverTag.style.display = 'block';
    stats.hoverPaints++;
  }

  function labelOf(el) {
    var label = el.tagName ? el.tagName.toLowerCase() : 'element';
    if (el.id) label += '#' + el.id;
    else if (el.classList && el.classList.length) {
      label += '.' + Array.prototype.slice.call(el.classList).slice(0, 2).join('.');
    }
    return label;
  }

  /* -------------------------------------------------------------- selectors */

  function safeQuery(selector) {
    try {
      return document.querySelector(selector);
    } catch (error) {
      return null;
    }
  }

  function countMatches(selector) {
    try {
      return document.querySelectorAll(selector).length;
    } catch (error) {
      return 0;
    }
  }

  function usableClass(name) {
    if (!name || name.length > 42) return false;
    if (/^\d/.test(name)) return false;
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) return false;
    if (name.length > 26 && /[0-9a-f]{6,}/i.test(name)) return false;
    if (/\d{4,}/.test(name) && name.length > 18) return false;
    return true;
  }

  function classListOf(el) {
    var out = [];
    if (!el.classList) return out;
    for (var i = 0; i < el.classList.length && out.length < 3; i++) {
      if (usableClass(el.classList[i])) out.push(el.classList[i]);
    }
    return out;
  }

  function selectorFor(el) {
    stats.selectorBuilds++;
    if (!el || el.nodeType !== 1) return '';
    if (el === document.documentElement) return 'html';
    if (el === document.body) return 'body';

    if (el.id) {
      var byId = '#' + CSS.escape(el.id);
      if (countMatches(byId) === 1) return byId;
    }

    var classes = classListOf(el);
    var tag = el.tagName.toLowerCase();
    for (var i = 0; i < classes.length; i++) {
      var classSelector = '.' + CSS.escape(classes[i]);
      if (countMatches(classSelector) === 1) return classSelector;
      var tagClass = tag + classSelector;
      if (countMatches(tagClass) === 1) return tagClass;
    }

    var parts = [];
    var cursor = el;
    var depth = 0;
    while (cursor && cursor.nodeType === 1 && cursor !== document.documentElement && depth < 7) {
      depth++;
      if (cursor.id) {
        var idSelector = '#' + CSS.escape(cursor.id);
        if (countMatches(idSelector) === 1) {
          parts.unshift(idSelector);
          break;
        }
      }
      var currentTag = cursor.tagName.toLowerCase();
      var currentClasses = classListOf(cursor);
      var part = currentTag;
      if (currentClasses.length) {
        part += '.' + currentClasses.map(function (name) { return CSS.escape(name); }).join('.');
      }
      var parent = cursor.parentElement;
      if (parent) {
        var same;
        try {
          same = parent.querySelectorAll(':scope > ' + part);
        } catch (error) {
          same = [];
        }
        if (same.length > 1) {
          // :nth-of-type counts same-tag siblings, not every child of the parent.
          var sameTag = Array.prototype.filter.call(cursor.parentElement.children, function (child) {
            return child.tagName === cursor.tagName;
          });
          part += ':nth-of-type(' + (sameTag.indexOf(cursor) + 1) + ')';
        }
      }
      parts.unshift(part);
      var candidate = parts.join(' > ');
      if (countMatches(candidate) === 1) return candidate;
      cursor = parent;
    }

    return parts.join(' > ');
  }

  function similarFor(el) {
    var parent = el.parentElement;
    if (!parent) return null;
    var parentSelector = selectorFor(parent);
    if (!parentSelector) return null;
    var tag = el.tagName.toLowerCase();
    var classes = classListOf(el);
    var parentTag = parent.tagName ? parent.tagName.toLowerCase() : '';
    // Repeated cards share a class. A bare "body > div" would also match an
    // unrelated section and turn one price into a two-part group, so tag-only
    // grouping is limited to lists and articles.
    var candidates = [];
    classes.slice(0, 2).forEach(function (name) {
      candidates.push(parentSelector + ' > .' + CSS.escape(name));
      candidates.push(parentSelector + ' > ' + tag + '.' + CSS.escape(name));
    });
    if (!classes.length && (/^(li|tr|article)$/.test(tag) || /^(ul|ol|tbody)$/.test(parentTag))) {
      candidates.push(parentSelector + ' > ' + tag);
    }

    for (var i = 0; i < candidates.length; i++) {
      var matched = countMatches(candidates[i]);
      if (matched >= 2 && matched <= 200) return { selector: candidates[i], count: matched };
    }
    return null;
  }

  function textOf(el) {
    var text = String(el.innerText || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, 320);
  }

  /* --------------------------------------------------------------- state */

  function finalSelector(entry) {
    return entry.useSimilar && entry.similarSelector ? entry.similarSelector : entry.selector;
  }

  function removeEntry(kind, index) {
    var list = kind === 'watch' ? watch : ignore;
    var entry = list[index];
    if (!entry) return;
    stats.removed++;
    if (entry.mark && entry.mark.parentNode) entry.mark.parentNode.removeChild(entry.mark);
    if (entry.badge && entry.badge.parentNode) entry.badge.parentNode.removeChild(entry.badge);
    list.splice(index, 1);
    renumber(kind);
    drawTray();
    updateControls();
    scheduleSelections();
  }

  function clearList(kind) {
    var list = kind === 'watch' ? watch : ignore;
    while (list.length) {
      var entry = list.pop();
      if (entry.mark && entry.mark.parentNode) entry.mark.parentNode.removeChild(entry.mark);
      if (entry.badge && entry.badge.parentNode) entry.badge.parentNode.removeChild(entry.badge);
    }
    drawTray();
    updateControls();
    scheduleSelections();
  }

  function findSelection(list, el) {
    for (var i = 0; i < list.length; i++) {
      var current = list[i].el;
      // A part carried over from an earlier session may not exist on this page.
      if (current && (current === el || (current.contains && current.contains(el)))) return i;
      var selector = finalSelector(list[i]);
      if (!selector) continue;
      try {
        if (el.matches(selector)) return i;
      } catch (error) {
        /* a detached selector may no longer be valid on this page */
      }
    }
    return -1;
  }

  function makeMarker(kind) {
    var mark = node('div', 'dw-mark');
    mark.setAttribute('data-kind', kind);
    var badge = node('div', 'dw-badge', '0');
    badge.setAttribute('data-kind', kind);
    overlayLayer.append(mark, badge);
    return { mark: mark, badge: badge };
  }

  function addSelection(el, kind, presetSelector, quiet, exact) {
    if (!el || el.nodeType !== 1 || el === host || el === document.documentElement) {
      stats.rejected++;
      return null;
    }
    stats.addAttempts++;
    var list = kind === 'watch' ? watch : ignore;
    var cap = kind === 'watch' ? MAX_WATCH : MAX_IGNORE;
    if (list.length >= cap) {
      if (!quiet) showToast('You can select up to ' + cap + ' parts in this group.');
      return null;
    }

    if (presetSelector) {
      for (var saved = 0; saved < list.length; saved++) {
        if (list[saved].selector === presetSelector) return list[saved];
      }
    }

    // Prefill must preserve a parent and a nested child that were saved
    // together. Normal clicks still treat a click inside a selected part as a
    // toggle for that part.
    if (!exact) {
      var existing = findSelection(list, el);
      if (existing >= 0) return list[existing];

      var other = kind === 'watch' ? ignore : watch;
      var conflict = findSelection(other, el);
      if (conflict >= 0) removeEntry(kind === 'watch' ? 'ignore' : 'watch', conflict);
    }

    var selector = presetSelector || selectorFor(el);
    if (!selector) return null;
    // A saved selector already describes exactly what to watch. Offering a
    // "similar items" toggle for it changed the saved selector behind the
    // user's back, so the toggle is only for freshly clicked elements.
    var similar = !presetSelector && kind === 'watch' ? similarFor(el) : null;
    var markers = makeMarker(kind);
    var entry = {
      el: el,
      selector: selector,
      text: textOf(el),
      similarSelector: similar ? similar.selector : '',
      similarCount: similar ? similar.count : 0,
      // Clicked groups are offered in the tray but start at one element so a
      // single click never silently watches unrelated cards elsewhere.
      useSimilar: false,
      mark: markers.mark,
      badge: markers.badge,
    };
    list.push(entry);
    stats.added++;
    renumber(kind);
    drawTray();
    updateControls();
    paintSelection(entry, kind);
    if (!quiet) {
      showToast(
        kind === 'watch'
          ? 'Added to watch. Click it again to remove it.'
          : 'Added to Never watch. Click it again to remove it.'
      );
    }
    return entry;
  }

  function renumber(kind) {
    var list = kind === 'watch' ? watch : ignore;
    for (var i = 0; i < list.length; i++) {
      if (list[i].badge) list[i].badge.textContent = String(i + 1);
    }
  }

  function paintSelection(entry, kind) {
    if (!entry || !entry.mark) return;
    var rect = entry.el && entry.el.isConnected ? entry.el.getBoundingClientRect() : null;
    var visible = rect && onScreen(rect);
    entry.mark.style.display = visible ? 'block' : 'none';
    entry.badge.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    place(entry.mark, rect);
    entry.badge.style.transform = 'translate3d(' + Math.max(0, rect.left - 8) + 'px,' + Math.max(0, rect.top - 8) + 'px,0)';
    if (kind) entry.mark.setAttribute('data-kind', kind);
  }

  function scheduleSelections() {
    if (selectionFrameQueued) return;
    selectionFrameQueued = true;
    window.requestAnimationFrame(function () {
      selectionFrameQueued = false;
      for (var i = 0; i < watch.length; i++) paintSelection(watch[i], 'watch');
      for (var j = 0; j < ignore.length; j++) paintSelection(ignore[j], 'ignore');
    });
  }

  /* ----------------------------------------------------------------- tray */

  function itemName(entry) {
    var selector = finalSelector(entry);
    var el = entry.el;
    var name = el && el.getAttribute ? el.getAttribute('aria-label') || el.getAttribute('title') || '' : '';
    if (!name && el) name = (el.tagName || '').toLowerCase();
    return name || selector;
  }

  function trayItem(entry, kind, index) {
    var row = node('div', 'dw-item');
    row.setAttribute('data-kind', kind);
    row.setAttribute('data-dw-item', kind);
    row.append(node('span', 'dw-item-index', String(index + 1)));
    var main = node('div', 'dw-item-main');
    main.append(node('span', 'dw-item-name', itemName(entry)));
    main.append(node('span', 'dw-item-sel', finalSelector(entry)));
    if (entry.text) main.append(node('span', 'dw-item-text', entry.text));
    if (kind === 'watch' && entry.similarCount >= 2) {
      var similar = node('button', 'dw-similar' + (entry.useSimilar ? '' : ' is-off'));
      similar.type = 'button';
      similar.textContent = (entry.useSimilar ? '✓ all ' : 'just 1 of ') + entry.similarCount + ' similar';
      similar.title = entry.useSimilar ? 'Watch only this element' : 'Watch every element that matches the same pattern';
      similar.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        entry.useSimilar = !entry.useSimilar;
        similar.className = 'dw-similar' + (entry.useSimilar ? '' : ' is-off');
        similar.textContent = (entry.useSimilar ? '✓ all ' : 'just 1 of ') + entry.similarCount + ' similar';
        showToast(
          entry.useSimilar
            ? 'Watching all ' + entry.similarCount + ' matching elements.'
            : 'Watching only this element.'
        );
        drawTray();
        updateControls();
      });
      main.append(similar);
    }
    row.append(main);
    var remove = button('dw-item-x', '×', function (event) {
      event.stopPropagation();
      removeEntry(kind, index);
    });
    remove.title = 'Remove this part';
    remove.setAttribute('data-dw-remove', String(index));
    row.append(remove);
    row.addEventListener('click', function () {
      if (!entry.el || !entry.el.scrollIntoView) return;
      try {
        entry.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
      } catch (error) {
        entry.el.scrollIntoView();
      }
      entry.mark.style.transition = 'box-shadow .15s';
      entry.mark.style.boxShadow = '0 0 0 4px rgba(79,70,229,.35)';
      setTimeout(function () { entry.mark.style.boxShadow = 'none'; }, 900);
      scheduleSelections();
    });
    return row;
  }

  function group(kind, label) {
    var list = kind === 'watch' ? watch : ignore;
    var wrap = node('div', 'dw-group');
    wrap.setAttribute('data-kind', kind);
    var head = node('div', 'dw-group-head');
    head.append(node('span', 'dw-dot'), node('span', null, label), node('span', 'dw-group-count', String(list.length)));
    if (list.length) {
      var clear = button('dw-clear', 'Clear', function (event) {
        event.stopPropagation();
        clearList(kind);
      });
      clear.setAttribute('data-dw-clear', kind);
      head.append(clear);
    }
    wrap.append(head);
    if (!list.length) {
      wrap.append(node('div', 'dw-empty', kind === 'watch' ? 'Nothing watched yet.' : 'Nothing ignored yet.'));
      return wrap;
    }
    list.forEach(function (entry, index) { wrap.append(trayItem(entry, kind, index)); });
    return wrap;
  }

  function drawTray() {
    trayBody.replaceChildren(group('watch', 'Watching'), group('ignore', 'Never watch'));
    watchCount.textContent = String(watch.length);
    ignoreCount.textContent = String(ignore.length);
    watchCount.classList.toggle('is-zero', watch.length === 0);
    ignoreCount.classList.toggle('is-zero', ignore.length === 0);
    trayTitle.textContent = watch.length + ignore.length ? 'Your selection · ' + (watch.length + ignore.length) : 'Your selection';
  }

  /* --------------------------------------------------------------- modes */

  function setMode(next) {
    if (done) return;
    mode = next;
    if (next) lastMode = next;
    stats.mode = next;
    hoverEl = null;
    hideHover();
    watchBtn.classList.toggle('is-active', mode === 'watch');
    ignoreBtn.classList.toggle('is-active', mode === 'ignore');
    pauseBtn.disabled = !mode && !lastMode;
    pauseBtn.textContent = mode ? 'Pause' : lastMode ? 'Resume' : 'Pause';
    pauseBtn.classList.toggle('is-paused', !mode && !!lastMode);
    document.documentElement.style.cursor = mode ? 'crosshair' : '';
    updateHint();
  }

  function toggleMode(next) {
    setMode(mode === next ? null : next);
  }

  function togglePause() {
    if (mode) setMode(null);
    else if (lastMode) setMode(lastMode);
  }

  function updateHint() {
    stateChip.classList.toggle('is-watch', mode === 'watch');
    stateChip.classList.toggle('is-ignore', mode === 'ignore');
    stateChip.textContent = mode === 'watch' ? 'Watching' : mode === 'ignore' ? 'Ignoring' : 'Browsing';
    hintLead.textContent =
      mode === 'watch'
        ? 'Click parts to watch — click one again to remove it.'
        : mode === 'ignore'
          ? 'Click parts to never watch — ads, ratings, timestamps.'
          : 'Browsing — selection is off. Choose a mode to start selecting.';
    var tail = node('span', 'dw-long');
    if (mode) {
      tail.append('Esc pauses · ');
      var enter = node('kbd', null, 'Enter');
      tail.append(enter, ' applies');
    } else {
      tail.append('Page links stay locked while the studio is open.');
    }
    hint.replaceChildren(hintLead, tail);
  }

  function updateControls() {
    var total = watch.length + ignore.length;
    // Empty is a valid result: it means "watch the whole page". Keeping Apply
    // enabled lets someone clear both groups instead of being trapped.
    applyBtn.disabled = false;
    applyBtn.textContent = total ? 'Apply ' + total : 'Apply whole page';
    updateHint();
  }

  /* --------------------------------------------------------------- events */

  var lastX = 0;
  var lastY = 0;

  function isStudioTarget(target) {
    return target === host || (target && target.getRootNode && target.getRootNode() === root);
  }

  function onPointerMove(event) {
    stats.moveEvents++;
    if (!mode) {
      if (hoverEl) {
        hoverEl = null;
        hideHover();
      }
      return;
    }
    lastX = event.clientX;
    lastY = event.clientY;
    if (frameQueued) return;
    frameQueued = true;
    window.requestAnimationFrame(function () {
      frameQueued = false;
      if (!mode) return;
      var el = document.elementFromPoint(lastX, lastY);
      if (!el || isStudioTarget(el) || el === document.documentElement) {
        hoverEl = null;
        hideHover();
        return;
      }
      if (el === hoverEl) return;
      hoverEl = el;
      paintHover(el, mode);
    });
  }

  function onClick(event) {
    if (isStudioTarget(event.target)) return;
    if (!mode || done) return;
    stats.clicks++;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    var el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || isStudioTarget(el) || el === document.documentElement) {
      stats.rejected++;
      return;
    }
    var list = mode === 'watch' ? watch : ignore;
    var index = findSelection(list, el);
    if (index >= 0) removeEntry(mode, index);
    else addSelection(el, mode, '', false);
  }

  function onKey(event) {
    if (event.defaultPrevented) return;
    var target = event.target;
    var typing =
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
      !isStudioTarget(target);
    if (typing && !event.altKey) return;

    if (event.altKey && (event.key === '1' || event.code === 'Digit1')) {
      event.preventDefault();
      toggleMode('watch');
      return;
    }
    if (event.altKey && (event.key === '2' || event.code === 'Digit2')) {
      event.preventDefault();
      toggleMode('ignore');
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (mode) setMode(null);
      else cancel();
      return;
    }
    if (event.key === 'Enter' && mode) {
      event.preventDefault();
      apply();
    }
  }

  function onScroll() {
    if (hoverEl) {
      hoverEl = null;
      hideHover();
    }
    if (watch.length || ignore.length) scheduleSelections();
  }

  function onResize() {
    if (hoverEl) {
      hoverEl = null;
      hideHover();
    }
    scheduleSelections();
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('is-visible');
      toastTimer = null;
    }, 2600);
  }

  /* --------------------------------------------------------------- finish */

  function payload() {
    function map(entry) {
      return {
        selector: finalSelector(entry),
        baseSelector: entry.selector,
        text: entry.text,
        similarSelector: entry.similarSelector,
        similarCount: entry.similarCount,
      };
    }
    return {
      pageTitle: String(document.title || ''),
      watch: watch.map(map),
      ignore: ignore.map(map),
    };
  }

  function apply() {
    if (done) return;
    setMode(null);
    done = true;
    document.documentElement.style.cursor = '';
    var data = payload();
    var api = window.__driftwatchPicker;
    if (api && api.applyStudio) api.applyStudio(data);
    else if (api && api.chooseMany) api.chooseMany({ selectors: data.watch });
  }

  function cancel() {
    if (done) return;
    done = true;
    document.documentElement.style.cursor = '';
    if (window.__driftwatchPicker && window.__driftwatchPicker.cancel) {
      window.__driftwatchPicker.cancel();
    }
  }

  /* --------------------------------------------------------------- boot */

  document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize, true);
  window.addEventListener('load', scheduleSelections, true);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleSelections).catch(function () {});
  }

  function addDetached(selector, kind) {
    var list = kind === 'watch' ? watch : ignore;
    var cap = kind === 'watch' ? MAX_WATCH : MAX_IGNORE;
    if (list.length >= cap) return;
    if (list.some(function (entry) { return entry.selector === selector; })) return;
    list.push({
      el: null,
      selector: selector,
      text: '',
      similarSelector: '',
      similarCount: 0,
      useSimilar: false,
      mark: null,
      badge: null,
    });
  }

  function prefill() {
    var initialWatch = Array.isArray(options.watch) ? options.watch : [];
    var initialIgnore = Array.isArray(options.ignore) ? options.ignore : [];
    initialWatch.slice(0, MAX_WATCH).forEach(function (selector) {
      var el = safeQuery(selector);
      if (el) addSelection(el, 'watch', selector, true, true);
      else addDetached(selector, 'watch');
    });
    initialIgnore.slice(0, MAX_IGNORE).forEach(function (selector) {
      var el = safeQuery(selector);
      if (el) addSelection(el, 'ignore', selector, true, true);
      else addDetached(selector, 'ignore');
    });
    drawTray();
    updateControls();
    setMode(options.mode === 'ignore' ? 'ignore' : options.mode === 'watch' ? 'watch' : null);
  }

  prefill();

  window.__driftwatchStudio = {
    setMode: setMode,
    apply: apply,
    cancel: cancel,
    add: function (selector, kind) {
      var el = safeQuery(selector);
      return el ? !!addSelection(el, kind === 'ignore' ? 'ignore' : 'watch', selector, true) : false;
    },
    getState: function () {
      return {
        mode: mode,
        watch: watch.map(function (entry) {
          return { selector: finalSelector(entry), baseSelector: entry.selector, text: entry.text, similarCount: entry.similarCount, useSimilar: entry.useSimilar };
        }),
        ignore: ignore.map(function (entry) { return { selector: finalSelector(entry), baseSelector: entry.selector, text: entry.text }; }),
        pageTitle: String(document.title || ''),
      };
    },
    getStats: function () {
      return Object.assign({}, stats, { paused: !mode });
    },
    toast: showToast,
  };
})();
