// Injected into the picker window for multi-select mode. The user clicks parts
// of the page to add them, clicks them again to remove them, then confirms from
// a floating toolbar. Reports every chosen selector at once.

const MULTI_PICKER_SCRIPT = `
(function () {
  if (window.__driftwatchMultiPickerActive) return;
  window.__driftwatchMultiPickerActive = true;
  if (!document.body) return;

  var Z = 2147483600;
  var ACCENT = '#2563eb';
  var SELECTED = '#10b981';
  var selections = [];
  var current = null;
  var done = false;

  function make(tagName, styles) {
    var node = document.createElement(tagName);
    node.setAttribute('style', styles);
    return node;
  }

  var banner = make(
    'div',
    'position:fixed;top:0;left:0;right:0;z-index:' + (Z + 3) + ';padding:10px 16px;' +
      'font:600 13px/1.4 "Segoe UI",system-ui,sans-serif;color:#fff;' +
      'background:linear-gradient(90deg,#2563eb,#6366f1);text-align:center;' +
      'box-shadow:0 2px 12px rgba(15,23,42,.28);pointer-events:auto;letter-spacing:.01em;' +
      'padding-right:52px;-webkit-app-region:drag;user-select:none'
  );
  banner.setAttribute('data-dw-multi-banner', '1');
  banner.textContent = 'Click parts to add or remove · Enter to use them · Esc to cancel';

  var close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.title = 'Cancel';
  close.setAttribute('aria-label', 'Cancel and close the picker');
  close.setAttribute('data-dw-window-control', '1');
  close.setAttribute(
    'style',
    'position:absolute;right:9px;top:50%;transform:translateY(-50%);width:24px;height:24px;' +
      'padding:0;border:1px solid rgba(255,255,255,.28);border-radius:7px;background:rgba(255,255,255,.16);' +
      'color:#fff;font:600 16px/1 "Segoe UI",system-ui,sans-serif;cursor:pointer;' +
      '-webkit-app-region:no-drag;pointer-events:auto'
  );
  close.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  });
  banner.appendChild(close);

  var hoverBox = make(
    'div',
    'position:fixed;z-index:' + (Z + 1) + ';pointer-events:none;border:2px solid ' + ACCENT + ';' +
      'background:rgba(37,99,235,.12);border-radius:4px;display:none;box-sizing:border-box'
  );

  var hoverTag = make(
    'div',
    'position:fixed;z-index:' + (Z + 2) + ';pointer-events:none;display:none;padding:2px 6px;' +
      'border-radius:5px;background:' + ACCENT + ';color:#fff;' +
      'font:600 11px/1.5 "Segoe UI",system-ui,sans-serif;white-space:nowrap;max-width:320px;' +
      'overflow:hidden;text-overflow:ellipsis'
  );

  var toolbar = make(
    'div',
    'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:' + (Z + 4) + ';' +
      'display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;' +
      'background:rgba(15,23,42,.95);color:#fff;box-shadow:0 10px 30px rgba(15,23,42,.35);' +
      'font:600 13px/1.4 "Segoe UI",system-ui,sans-serif;pointer-events:auto;white-space:nowrap'
  );
  toolbar.setAttribute('data-dw-multi-toolbar', '1');

  var count = document.createElement('span');
  count.className = 'dw-multi-count';
  count.setAttribute('data-dw-multi-count', '1');
  count.setAttribute('style', 'margin-right:4px;color:#e2e8f0');

  function toolbarButton(label, styles, attribute) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.setAttribute(attribute, '1');
    btn.setAttribute(
      'style',
      'border:0;border-radius:8px;padding:7px 12px;font:600 12px/1.2 "Segoe UI",system-ui,sans-serif;' +
        'cursor:pointer;' + styles
    );
    return btn;
  }

  var useBtn = toolbarButton(
    'Use these parts',
    'background:linear-gradient(90deg,#3b82f6,#6366f1);color:#fff',
    'data-dw-multi-use'
  );
  var clearBtn = toolbarButton('Clear', 'background:rgba(255,255,255,.14);color:#fff', 'data-dw-multi-clear');
  var cancelBtn = toolbarButton('Cancel', 'background:transparent;color:#cbd5e1', 'data-dw-multi-cancel');

  toolbar.appendChild(count);
  toolbar.appendChild(useBtn);
  toolbar.appendChild(clearBtn);
  toolbar.appendChild(cancelBtn);

  document.documentElement.appendChild(banner);
  document.documentElement.appendChild(hoverBox);
  document.documentElement.appendChild(hoverTag);
  document.documentElement.appendChild(toolbar);

  function isOverlay(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node === banner || banner.contains(node) || node === hoverBox || node === hoverTag || node === toolbar) return true;
    if (toolbar.contains(node)) return true;
    return node.hasAttribute('data-dw-selected-overlay');
  }

  function unique(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch (err) {
      return false;
    }
  }

  function cssPath(target) {
    if (!target || target.nodeType !== 1) return '';
    if (target.id) {
      var byId = '#' + CSS.escape(target.id);
      if (unique(byId)) return byId;
    }
    var classes = Array.prototype.slice.call(target.classList || []);
    for (var i = 0; i < classes.length; i++) {
      var cls = classes[i];
      if (!cls || /^[0-9]/.test(cls)) continue;
      var classSelector = '.' + CSS.escape(cls);
      if (unique(classSelector)) return classSelector;
    }
    var parts = [];
    var node = target;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id) {
        var idSelector = '#' + CSS.escape(node.id);
        if (unique(idSelector)) {
          parts.unshift(idSelector);
          break;
        }
      }
      var part = node.tagName.toLowerCase();
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (child) {
          return child.tagName === node.tagName;
        });
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  function similarSelector(target) {
    var parent = target.parentElement;
    if (!parent) return null;
    var parentSelector = cssPath(parent);
    if (!parentSelector) return null;

    var tag = target.tagName.toLowerCase();
    var candidates = [parentSelector + ' > ' + tag];
    var classes = Array.prototype.slice.call(target.classList || []);
    for (var i = 0; i < classes.length; i++) {
      if (!classes[i] || /^[0-9]/.test(classes[i])) continue;
      candidates.push(parentSelector + ' > .' + CSS.escape(classes[i]));
      candidates.push('.' + CSS.escape(classes[i]));
    }

    var best = null;
    for (var c = 0; c < candidates.length; c++) {
      var selector = candidates[c];
      var matched = 0;
      try {
        matched = document.querySelectorAll(selector).length;
      } catch (err) {
        continue;
      }
      if (matched < 2 || matched > 200) continue;
      if (!best || matched > best.count) best = { selector: selector, count: matched };
    }
    return best;
  }

  function textOf(el) {
    return String(el.innerText || el.textContent || '').split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').replace(/ +/g, ' ').trim().slice(0, 400);
  }

  function labelOf(el) {
    var label = el.tagName.toLowerCase();
    if (el.id) label += '#' + el.id;
    else if (el.classList && el.classList.length) label += '.' + Array.prototype.slice.call(el.classList).slice(0, 2).join('.');
    return label;
  }

  function paintHover(el) {
    if (!el || el === document.documentElement) {
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
      return;
    }
    var rect = el.getBoundingClientRect();
    hoverBox.style.display = 'block';
    hoverBox.style.top = rect.top + 'px';
    hoverBox.style.left = rect.left + 'px';
    hoverBox.style.width = rect.width + 'px';
    hoverBox.style.height = rect.height + 'px';
    hoverTag.style.display = 'block';
    hoverTag.textContent = labelOf(el);
    hoverTag.style.top = Math.max(0, rect.top - 20) + 'px';
    hoverTag.style.left = Math.max(0, rect.left) + 'px';
  }

  function paintSelection(entry) {
    var el = entry.el;
    var rect = el && el.isConnected ? el.getBoundingClientRect() : null;
    var visible =
      rect &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth;

    entry.outline.style.display = visible ? 'block' : 'none';
    entry.badge.style.display = visible ? 'block' : 'none';
    if (!visible) return;

    entry.outline.style.top = rect.top + 'px';
    entry.outline.style.left = rect.left + 'px';
    entry.outline.style.width = rect.width + 'px';
    entry.outline.style.height = rect.height + 'px';
    entry.badge.style.top = Math.max(0, rect.top - 10) + 'px';
    entry.badge.style.left = Math.max(0, rect.left - 10) + 'px';
  }

  var scheduled = false;
  function repaint() {
    scheduled = false;
    for (var i = 0; i < selections.length; i++) paintSelection(selections[i]);
    if (current) paintHover(current);
  }

  function scheduleRepaint() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(repaint);
  }

  function renumber() {
    for (var i = 0; i < selections.length; i++) {
      selections[i].badge.textContent = String(i + 1);
    }
  }

  function updateToolbar() {
    count.textContent = selections.length + (selections.length === 1 ? ' part selected' : ' parts selected');
    useBtn.disabled = selections.length === 0;
    useBtn.style.opacity = selections.length ? '1' : '0.5';
    useBtn.style.cursor = selections.length ? 'pointer' : 'default';
  }

  function addSelection(el) {
    var selector = cssPath(el);
    if (!selector) return;

    var outline = make(
      'div',
      'position:fixed;z-index:' + (Z + 1) + ';pointer-events:none;border:2px solid ' + SELECTED + ';' +
        'background:rgba(16,185,129,.10);border-radius:4px;box-sizing:border-box;display:none'
    );
    outline.setAttribute('data-dw-selected-overlay', '1');

    var badge = make(
      'div',
      'position:fixed;z-index:' + (Z + 2) + ';pointer-events:none;display:none;width:20px;height:20px;' +
        'border-radius:50%;background:' + SELECTED + ';color:#fff;text-align:center;' +
        'font:700 11px/20px "Segoe UI",system-ui,sans-serif;box-shadow:0 1px 4px rgba(15,23,42,.35)'
    );
    badge.setAttribute('data-dw-selected-overlay', '1');

    document.documentElement.appendChild(outline);
    document.documentElement.appendChild(badge);

    var similar = similarSelector(el);
    var entry = {
      el: el,
      selector: selector,
      text: textOf(el),
      similarSelector: similar ? similar.selector : '',
      similarCount: similar ? similar.count : 0,
      outline: outline,
      badge: badge,
    };

    selections.push(entry);
    renumber();
    updateToolbar();
    paintSelection(entry);
  }

  function removeSelection(index) {
    var entry = selections[index];
    if (!entry) return;
    if (entry.outline.parentNode) entry.outline.parentNode.removeChild(entry.outline);
    if (entry.badge.parentNode) entry.badge.parentNode.removeChild(entry.badge);
    selections.splice(index, 1);
    renumber();
    updateToolbar();
  }

  function clearSelections() {
    for (var i = selections.length - 1; i >= 0; i--) removeSelection(i);
  }

  function confirm() {
    if (done || !selections.length) return;
    done = true;
    var payload = {
      selectors: selections.map(function (entry) {
        return {
          selector: entry.selector,
          text: entry.text,
          similarSelector: entry.similarSelector,
          similarCount: entry.similarCount,
        };
      }),
    };
    if (window.__driftwatchPicker && window.__driftwatchPicker.chooseMany) {
      window.__driftwatchPicker.chooseMany(payload);
    }
  }

  function cancel() {
    if (done) return;
    done = true;
    if (window.__driftwatchPicker && window.__driftwatchPicker.cancel) {
      window.__driftwatchPicker.cancel();
    }
  }

  function onMove(event) {
    var el = document.elementFromPoint(event.clientX, event.clientY);
    if (el && isOverlay(el)) return;
    if (!el || el.nodeType !== 1 || el === document.documentElement) {
      current = null;
      paintHover(null);
      return;
    }
    current = el;
    paintHover(el);
  }

  function onClick(event) {
    if (isOverlay(event.target)) return; // toolbar buttons handle their own clicks

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (done) return;

    var el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || isOverlay(el)) el = current;
    if (!el || el.nodeType !== 1 || el === document.documentElement) return;

    for (var i = 0; i < selections.length; i++) {
      if (selections[i].el === el || selections[i].el.contains(el)) {
        removeSelection(i);
        return;
      }
    }
    addSelection(el);
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      confirm();
    }
  }

  function onScrollOrResize() {
    scheduleRepaint();
  }

  useBtn.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    confirm();
  });
  clearBtn.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    clearSelections();
  });
  cancelBtn.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  });

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize, true);

  updateToolbar();
})();
`;

module.exports = { MULTI_PICKER_SCRIPT };
