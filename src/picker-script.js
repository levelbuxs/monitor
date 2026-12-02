// Injected into the picker window. Outlines the element under the cursor,
// blocks links, and reports a CSS selector back to the app.

const PICKER_SCRIPT = `
(function () {
  if (window.__driftwatchPickerActive) return;
  window.__driftwatchPickerActive = true;
  if (!document.body) return;

  var banner = document.createElement('div');
  banner.setAttribute(
    'style',
    'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:10px 16px;' +
      'font:600 13px/1.4 "Segoe UI",system-ui,sans-serif;color:#fff;' +
      'background:linear-gradient(90deg,#2563eb,#6366f1);text-align:center;' +
      'box-shadow:0 2px 12px rgba(15,23,42,.28);pointer-events:auto;letter-spacing:.01em;' +
      'padding-right:52px;-webkit-app-region:drag;user-select:none'
  );
  banner.textContent = 'Click the part of the page you want to watch  \\u00b7  Esc to cancel';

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
    if (window.__driftwatchPicker && window.__driftwatchPicker.cancel) {
      window.__driftwatchPicker.cancel();
    }
  });
  banner.appendChild(close);

  var box = document.createElement('div');
  box.setAttribute(
    'style',
    'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #2563eb;' +
      'background:rgba(37,99,235,.14);border-radius:4px;display:none'
  );

  var tag = document.createElement('div');
  tag.setAttribute(
    'style',
    'position:fixed;z-index:2147483647;pointer-events:none;display:none;padding:2px 6px;' +
      'border-radius:5px;background:#2563eb;color:#fff;font:600 11px/1.5 "Segoe UI",system-ui,sans-serif'
  );

  document.documentElement.appendChild(banner);
  document.documentElement.appendChild(box);
  document.documentElement.appendChild(tag);

  var current = null;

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

  // A selector that matches the clicked element and its look-alike siblings,
  // so a product grid can be watched item by item.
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
      var count = 0;
      try {
        count = document.querySelectorAll(selector).length;
      } catch (err) {
        continue;
      }
      if (count < 2 || count > 200) continue;
      if (!best || count > best.count) best = { selector: selector, count: count };
    }
    return best;
  }

  function paint(el) {
    if (!el || el === box || el === tag || el === banner) return;
    var rect = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.top = rect.top + 'px';
    box.style.left = rect.left + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
    tag.style.display = 'block';
    tag.textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '');
    tag.style.top = Math.max(0, rect.top - 20) + 'px';
    tag.style.left = Math.max(0, rect.left) + 'px';
  }

  function onMove(event) {
    var el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || el === banner || banner.contains(el) || el === box || el === tag) {
      current = null;
      return;
    }
    current = el;
    paint(el);
  }

  function onClick(event) {
    if (!current || event.target === banner || banner.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    var text = (current.innerText || current.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400);
    var similar = similarSelector(current);
    if (window.__driftwatchPicker && window.__driftwatchPicker.choose) {
      window.__driftwatchPicker.choose({
        selector: cssPath(current),
        text: text,
        similarSelector: similar ? similar.selector : '',
        similarCount: similar ? similar.count : 0,
      });
    }
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (window.__driftwatchPicker) window.__driftwatchPicker.cancel();
    }
  }

  function onScroll() {
    if (current) paint(current);
  }

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
})();
`;

module.exports = { PICKER_SCRIPT };
