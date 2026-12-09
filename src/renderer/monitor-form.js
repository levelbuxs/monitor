/* Driftwatch new/edit monitor form.
   Self-contained so the form's layout and state can change without touching the
   watchlist or history code. Loaded after app.js and reached through
   window.DriftwatchForm.open(). */

(function () {
  'use strict';

  const bridge = window.api;
  const MIN_INTERVAL = 10;
  const MAX_INTERVAL = 30 * 24 * 60 * 60;
  const MAX_PARTS = 10;
  const MAX_EXCLUDES = 10;

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function shorten(text, length) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    return clean.length > length ? clean.slice(0, length - 1) + '…' : clean;
  }

  function fmtInterval(sec) {
    const n = Math.max(1, Math.round(Number(sec) || 0));
    if (n < 60) return n + ' sec';
    if (n < 3600) {
      const minutes = n / 60;
      return (Number.isInteger(minutes) ? minutes : Math.round(minutes * 10) / 10) + ' min';
    }
    if (n < 86400) {
      const hours = n / 3600;
      return (Number.isInteger(hours) ? hours : Math.round(hours * 10) / 10) + ' h';
    }
    const days = n / 86400;
    return (Number.isInteger(days) ? days : Math.round(days * 10) / 10) + ' d';
  }

  function clampInterval(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return 300;
    return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, n));
  }

  function parsePartLine(line) {
    const text = String(line == null ? '' : line).trim();
    const match = /^([^:]{1,30}):\s+(.+)$/.exec(text);
    if (match) return { label: match[1].trim(), selector: match[2].trim() };
    return { label: '', selector: text };
  }

  function partLine(part) {
    const selector = String(part.selector || '').trim();
    const label = String(part.label || '').trim();
    return label && selector ? label + ': ' + selector : selector;
  }

  function unitFor(seconds) {
    if (seconds % 86400 === 0) return 'day';
    if (seconds % 3600 === 0) return 'hour';
    if (seconds % 60 === 0) return 'min';
    return 'sec';
  }

  const UNIT_SECONDS = { sec: 1, min: 60, hour: 3600, day: 86400 };
  const UNIT_LABELS = { sec: 'seconds', min: 'minutes', hour: 'hours', day: 'days' };

  function intervalToSlider(sec) {
    const min = Math.log(MIN_INTERVAL);
    const max = Math.log(MAX_INTERVAL);
    return Math.round(((Math.log(sec) - min) / (max - min)) * 1000);
  }

  function sliderToInterval(value) {
    const min = Math.log(MIN_INTERVAL);
    const max = Math.log(MAX_INTERVAL);
    const raw = Math.exp(min + (Number(value) / 1000) * (max - min));
    if (raw < 60) return Math.max(MIN_INTERVAL, Math.round(raw / 5) * 5);
    if (raw < 3600) return Math.round(raw / 30) * 30;
    if (raw < 86400) return Math.round(raw / 300) * 300;
    return Math.round(raw / 3600) * 3600;
  }

  function openMonitorForm(monitor, preset) {
    const isEdit = !!monitor;
    const m = monitor || Object.assign(
      {
        name: '',
        url: '',
        selector: '',
        intervalSec: 300,
        notify: true,
        sound: true,
        ignoreNumbers: false,
        ignoreWords: [],
        watchMode: 'page',
        extraSelectors: [],
        excludeSelectors: [],
        itemTitleSelector: '',
        itemPriceSelector: '',
        settleMs: 5000,
        scrollBeforeCapture: true,
        fullPageSnapshot: true,
        conditions: { words: [], pattern: '', minAddedChars: 0 },
        pageTitle: '',
      },
      preset || {}
    );

    let parts = [];
    if (String(m.selector || '').trim()) parts.push({ label: '', selector: String(m.selector).trim() });
    (Array.isArray(m.extraSelectors) ? m.extraSelectors : []).forEach((line) => {
      const parsed = parsePartLine(line);
      if (parsed.selector) parts.push(parsed);
    });
    let excludes = (Array.isArray(m.excludeSelectors) ? m.excludeSelectors : []).map((line) => String(line).trim()).filter(Boolean);
    let pageTitle = String(m.pageTitle || '').trim();
    let intervalSec = clampInterval(m.intervalSec);
    let settleSec = Math.max(0, Math.min(60, Math.round((Number(m.settleMs == null ? 5000 : m.settleMs) / 1000) * 2) / 2));
    let saving = false;
    let titleSeq = 0;
    let titleTimer = null;
    let pickerBusy = false;

    const conditions = m.conditions && typeof m.conditions === 'object' ? m.conditions : {};
    const advancedOpen =
      (Array.isArray(m.ignoreWords) && m.ignoreWords.length > 0) ||
      (Array.isArray(conditions.words) && conditions.words.length > 0) ||
      String(conditions.pattern || '').trim() ||
      Number(conditions.minAddedChars) > 0;

    const panel = el('div', 'modal form-modal monitor-modal');
    panel.innerHTML = `
      <header class="modal-head monitor-head">
        <div class="modal-head-text">
          <span class="eyebrow">${isEdit ? 'Edit monitor' : 'New monitor'}</span>
          <h2>${isEdit ? 'Monitor settings' : 'Watch a page'}</h2>
          <p class="sub">${isEdit ? 'Changes to what you watch start a fresh baseline on the next check.' : 'Choose exactly what matters, and only hear about that.'}</p>
        </div>
        <button class="icon-btn monitor-close" type="button" data-close title="Close" aria-label="Close">✕</button>
      </header>

      <form class="form monitor-form" novalidate>
        <div class="monitor-body">
          <div class="monitor-layout">
            <div class="monitor-col monitor-main">
          <section class="panel-card page-panel">
            <div class="panel-title">
              <span class="panel-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>
              </span>
              <div>
                <h3>Page</h3>
                <p>The address and the name that appears in your watchlist.</p>
              </div>
              <span class="panel-num">01</span>
            </div>

            <div class="page-fields">
            <div class="field">
              <label for="f-url">Page URL</label>
              <div class="url-line">
                <input id="f-url" type="text" spellcheck="false" autocomplete="off" placeholder="https://www.example.com/page" value="${esc(m.url || '')}" />
                <button class="btn btn-ghost btn-sm url-open" type="button" data-open-url title="Open this page in your browser">Open ↗</button>
              </div>
              <p class="hint">Paste an address. Nothing opens until you choose <strong>Customize on page</strong>.</p>
            </div>

            <div class="field">
              <label for="f-name">Name <span class="opt">optional</span></label>
              <input id="f-name" type="text" spellcheck="false" autocomplete="off" placeholder="Use the page title" value="${esc(m.name || '')}" />
              <p class="hint" id="name-hint"></p>
            </div>
            </div>
          </section>

          <section class="panel-card watch-panel">
            <div class="panel-title">
              <span class="panel-icon is-watch" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>
              </span>
              <div>
                <h3>What to watch</h3>
                <p>Pick exact parts, or leave this empty to compare the readable text of the whole page.</p>
              </div>
              <span class="status-pill" id="watch-badge">Whole page</span>
            </div>

            <div id="part-list" class="part-list"></div>

            <div class="part-actions">
              <button class="btn btn-ghost btn-sm" type="button" data-add-part>+ Add selector</button>
              <button class="btn btn-ghost btn-sm accent-btn" type="button" data-pick-parts>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 7.5 18 2.5-7 7-2.5Z"/></svg>
                <span data-picker-label>Customize on page</span>
              </button>
            </div>

            <label class="check item-check">
              <input id="f-items" type="checkbox" ${m.watchMode === 'items' ? 'checked' : ''} />
              <span><strong>This is a list of items</strong><small>Report new products by name and price. Uses the first selector only.</small></span>
            </label>
            <div class="field-row tight item-fields" ${m.watchMode === 'items' ? '' : 'hidden'}>
              <div class="field">
                <label for="f-item-title">Item name selector <span class="opt">auto</span></label>
                <input id="f-item-title" type="text" spellcheck="false" placeholder="h2, a[href]" value="${esc(m.itemTitleSelector || '')}" />
              </div>
              <div class="field">
                <label for="f-item-price">Price selector <span class="opt">auto</span></label>
                <input id="f-item-price" type="text" spellcheck="false" placeholder=".price" value="${esc(m.itemPriceSelector || '')}" />
              </div>
            </div>
            <label class="check item-check community-share-option" id="f-share-walmart-row" ${m.watchMode === 'items' ? '' : 'hidden'}>
              <input id="f-share-walmart" type="checkbox" ${m.shareWalmart === true ? 'checked' : ''} />
              <span><strong>Share Walmart products with the Community</strong><small>Only on walmart.com item monitors. Your username and each item's title, price, Walmart link and image may be public. Empty or invalid captures will not overwrite the shared list.</small></span>
            </label>
          </section>

          <section class="panel-card ignore-panel">
            <div class="panel-title">
              <span class="panel-icon is-ignore" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><path d="m4 20 16-16"/></svg>
              </span>
              <div>
                <h3>Never watch</h3>
                <p>Ads, ratings and timestamps never count as a change.</p>
              </div>
              <span class="status-pill is-ignore" id="exclude-badge">None</span>
            </div>

            <div id="exclude-list" class="part-list exclude-list"></div>

            <div class="part-actions">
              <button class="btn btn-ghost btn-sm" type="button" data-add-exclude>+ Add selector</button>
              <button class="btn btn-ghost btn-sm danger-quiet" type="button" data-pick-exclude><span data-picker-label>Choose on page</span></button>
            </div>
            <p class="hint">Matched elements are removed before comparing. Clicking an ignored part again in the page studio removes it.</p>
          </section>

            </div>
            <div class="monitor-col monitor-side">
            <section class="panel-card schedule-panel">
              <div class="panel-title compact">
                <span class="panel-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/></svg>
                </span>
                <div><h3>Schedule</h3><p>How often to look for changes.</p></div>
                <span class="panel-num">02</span>
              </div>

              <label class="field-label" for="f-interval-value">Check every</label>
              <div class="interval-line">
                <input id="f-interval-value" class="interval-value" type="number" min="1" max="2592000" step="1" inputmode="decimal" value="5" />
                <select id="f-interval-unit" class="interval-unit" aria-label="Interval unit">
                  <option value="sec">seconds</option>
                  <option value="min">minutes</option>
                  <option value="hour">hours</option>
                  <option value="day">days</option>
                </select>
                <span class="interval-readout" id="interval-readout">every 5 min</span>
              </div>
              <input id="f-interval-range" class="range" type="range" min="0" max="1000" step="1" value="480" aria-label="Check frequency" />
              <div class="range-scale"><span>10 sec</span><span>1 hour</span><span>30 days</span></div>
              <div class="preset-row" role="group" aria-label="Quick intervals">
                <button class="preset-pill" type="button" data-preset="30">30 sec</button>
                <button class="preset-pill" type="button" data-preset="300">5 min</button>
                <button class="preset-pill" type="button" data-preset="900">15 min</button>
                <button class="preset-pill" type="button" data-preset="3600">1 hour</button>
                <button class="preset-pill" type="button" data-preset="21600">6 hours</button>
              </div>
              <p class="hint">Any number works. The shortest interval is 10 seconds.</p>

              <div class="option-list">
                <label class="option-row">
                  <input id="f-notify" type="checkbox" ${m.notify !== false ? 'checked' : ''} />
                  <span><strong>Desktop notification</strong><small>Tell me when the text changes.</small></span>
                </label>
                <label class="option-row">
                  <input id="f-sound" type="checkbox" ${m.sound !== false ? 'checked' : ''} />
                  <span><strong>Play a short ding</strong><small>A quick sound with each alert.</small></span>
                </label>
                <label class="option-row">
                  <input id="f-digits" type="checkbox" ${m.ignoreNumbers ? 'checked' : ''} />
                  <span><strong>Ignore digits</strong><small>“3 left” and “5 left” count as the same.</small></span>
                </label>
              </div>
            </section>

            <section class="panel-card capture-panel">
              <div class="panel-title compact">
                <span class="panel-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H8l1.4-2h5.2L16 6h1.5A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5Z"/><circle cx="12" cy="12.5" r="3.2"/></svg>
                </span>
                <div><h3>Capture</h3><p>Give slow pages time, and keep the design.</p></div>
                <span class="panel-num">03</span>
              </div>

              <div class="field">
                <label for="f-settle">Wait before capturing <span class="opt">seconds</span></label>
                <div class="wait-line">
                  <input id="f-settle" type="number" min="0" max="60" step="0.5" inputmode="decimal" value="${settleSec}" />
                  <span class="unit-tag">sec</span>
                  <span class="wait-readout" id="settle-readout">${settleSec}s</span>
                </div>
                <input id="f-settle-range" class="range" type="range" min="0" max="60" step="0.5" value="${settleSec}" aria-label="Wait before capturing" />
                <p class="hint">Starts after the page loads. Five seconds is a good default.</p>
              </div>

              <div class="option-list">
                <label class="option-row">
                  <input id="f-scroll" type="checkbox" ${m.scrollBeforeCapture !== false ? 'checked' : ''} />
                  <span><strong>Scroll to the bottom first</strong><small>Loads lazy images and sections before the snapshot.</small></span>
                </label>
                <label class="option-row">
                  <input id="f-full" type="checkbox" ${m.fullPageSnapshot !== false ? 'checked' : ''} />
                  <span><strong>Keep the page's own style</strong><small>Archive the full page with its CSS and images. Scripts are stripped.</small></span>
                </label>
              </div>
              <p class="hint">Page images are trimmed first when storage fills. Text history is always kept.</p>
            </section>
            </div>
          </div>

          <details class="panel-card advanced-panel" id="f-advanced" ${advancedOpen ? 'open' : ''}>
            <summary>
              <span class="advanced-title">Advanced</span>
              <span class="advanced-sub">Alert words, regex and ignored phrases</span>
              <span class="advanced-count" id="advanced-count">Optional</span>
              <span class="chev" aria-hidden="true">⌄</span>
            </summary>
            <div class="advanced-body">
              <div class="field">
                <label for="f-alert-words">Only alert when added text contains <span class="opt">any of, one per line</span></label>
                <textarea id="f-alert-words" rows="2" spellcheck="false" placeholder="lego&#10;clearance">${esc(((conditions.words) || []).join('\n'))}</textarea>
                <div class="field-row tight">
                  <div class="field">
                    <label for="f-alert-pattern">…or matches a pattern <span class="opt">regex</span></label>
                    <input id="f-alert-pattern" type="text" spellcheck="false" placeholder="\\$\\d+|in stock" value="${esc(conditions.pattern || '')}" />
                  </div>
                  <div class="field">
                    <label for="f-alert-min">Minimum new characters</label>
                    <input id="f-alert-min" type="number" min="0" max="100000" step="1" value="${Number(conditions.minAddedChars) || 0}" />
                  </div>
                </div>
                <p class="hint">Every change is still saved. These rules only decide whether you get a notification.</p>
              </div>

              <div class="field">
                <label for="f-ignore">Words that never count as a change <span class="opt">one per line</span></label>
                <textarea id="f-ignore" rows="2" spellcheck="false" placeholder="2 minutes ago">${esc((Array.isArray(m.ignoreWords) ? m.ignoreWords : []).join('\n'))}</textarea>
                <p class="hint">Removed before comparing. Wrap a changing timestamp in slashes, like <code>/\\d+ minutes? ago/</code>.</p>
              </div>
            </div>
          </details>

          <div class="test-result" hidden></div>
        </div>

        <footer class="modal-foot monitor-foot">
          <div class="form-error" hidden></div>
          <div class="foot-row">
            <button class="btn btn-ghost" type="button" data-test>Test page</button>
            <span class="foot-note" id="foot-note">Nothing is saved until you start watching.</span>
            <span class="spacer"></span>
            <button class="btn btn-ghost" type="button" data-close>Cancel</button>
            <button class="btn btn-primary" type="submit">${isEdit ? 'Save changes' : 'Start watching'}</button>
          </div>
        </footer>
      </form>
    `;

    const form = panel.querySelector('form');
    const urlInput = panel.querySelector('#f-url');
    const nameInput = panel.querySelector('#f-name');
    const nameHint = panel.querySelector('#name-hint');
    const partsList = panel.querySelector('#part-list');
    const excludesList = panel.querySelector('#exclude-list');
    const watchBadge = panel.querySelector('#watch-badge');
    const excludeBadge = panel.querySelector('#exclude-badge');
    const itemsToggle = panel.querySelector('#f-items');
    const itemFields = panel.querySelector('.item-fields');
    const shareToggle = panel.querySelector('#f-share-walmart');
    const shareRow = panel.querySelector('#f-share-walmart-row');
    const itemTitleInput = panel.querySelector('#f-item-title');
    const itemPriceInput = panel.querySelector('#f-item-price');
    const intervalValue = panel.querySelector('#f-interval-value');
    const intervalUnit = panel.querySelector('#f-interval-unit');
    const intervalRange = panel.querySelector('#f-interval-range');
    const intervalReadout = panel.querySelector('#interval-readout');
    const settleInput = panel.querySelector('#f-settle');
    const settleRange = panel.querySelector('#f-settle-range');
    const settleReadout = panel.querySelector('#settle-readout');
    const scrollToggle = panel.querySelector('#f-scroll');
    const fullToggle = panel.querySelector('#f-full');
    const ignoreInput = panel.querySelector('#f-ignore');
    const alertWordsInput = panel.querySelector('#f-alert-words');
    const alertPatternInput = panel.querySelector('#f-alert-pattern');
    const alertMinInput = panel.querySelector('#f-alert-min');
    const advancedBox = panel.querySelector('#f-advanced');
    const advancedCount = panel.querySelector('#advanced-count');
    const errorBox = panel.querySelector('.form-error');
    const testBox = panel.querySelector('.test-result');
    const footNote = panel.querySelector('#foot-note');
    const testButton = panel.querySelector('[data-test]');
    const submitButton = panel.querySelector('button[type="submit"]');
    const addPartButton = panel.querySelector('[data-add-part]');
    const pickPartsButton = panel.querySelector('[data-pick-parts]');
    const addExcludeButton = panel.querySelector('[data-add-exclude]');
    const pickExcludeButton = panel.querySelector('[data-pick-exclude]');
    const openUrlButton = panel.querySelector('[data-open-url]');

    function close() {
      if (titleTimer) {
        clearTimeout(titleTimer);
        titleTimer = null;
      }
      titleSeq++;
      if (pickerBusy && bridge.cancelPicker) bridge.cancelPicker();
      if (window.DriftwatchUI && window.DriftwatchUI.close) window.DriftwatchUI.close();
    }

    function showError(message) {
      errorBox.textContent = message || '';
      errorBox.hidden = !message;
      if (message) errorBox.scrollIntoView({ block: 'nearest' });
    }

    function clearError() {
      if (!errorBox.hidden) showError('');
    }

    /* ------------------------------------------------------------- page name */

    function updateNameHint() {
      const ownName = nameInput.value.trim();
      if (ownName) {
        nameHint.textContent = 'Used in the watchlist and notifications.';
        return;
      }
      if (pageTitle) {
        nameHint.textContent = 'Leave blank to use the page title “' + shorten(pageTitle, 100) + '”.';
      } else {
        nameHint.textContent = 'Leave blank and Driftwatch will name it from the page title.';
      }
    }

    function requestTitle(delay) {
      if (titleTimer) {
        clearTimeout(titleTimer);
        titleTimer = null;
      }
      const url = urlInput.value.trim();
      if (!/^https?:\/\//i.test(url) || !bridge.pageTitle) return;
      // A filled name never needs a title lookup. Skipping it keeps typing and
      // saving instant when the user has already named the monitor.
      if (nameInput.value.trim()) return;
      titleTimer = setTimeout(async () => {
        titleTimer = null;
        if (!panel.isConnected || nameInput.value.trim()) return;
        const seq = ++titleSeq;
        const result = await bridge.pageTitle(url).catch(() => null);
        if (
          seq !== titleSeq ||
          !panel.isConnected ||
          nameInput.value.trim() ||
          !result ||
          !result.ok ||
          !result.title
        ) {
          return;
        }
        pageTitle = String(result.title).trim();
        updateNameHint();
      }, delay == null ? 650 : delay);
    }

    urlInput.addEventListener('input', () => {
      pageTitle = '';
      titleSeq++;
      updateNameHint();
      if (urlInput.value.trim()) requestTitle(800);
    });
    urlInput.addEventListener('change', () => requestTitle(0));
    nameInput.addEventListener('input', () => {
      updateNameHint();
      if (!nameInput.value.trim()) requestTitle(250);
    });

    openUrlButton.addEventListener('click', () => {
      const url = absoluteUrl(urlInput.value);
      if (!url) {
        showError('Enter a valid http:// or https:// address first.');
        urlInput.focus();
        return;
      }
      bridge.openExternal(url);
    });

    /* ---------------------------------------------------------------- parts */

    function inputRow(className, placeholder, value, onInput) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = className;
      input.spellcheck = false;
      input.placeholder = placeholder;
      input.value = value || '';
      input.addEventListener('input', onInput);
      return input;
    }

    function removeButton(label, onClick) {
      const btn = el('button', 'row-remove', '×');
      btn.type = 'button';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.addEventListener('click', onClick);
      return btn;
    }

    function renderParts(focusIndex) {
      partsList.replaceChildren();
      parts.forEach((part, index) => {
        const row = el('div', 'part-row');
        row.setAttribute('data-part-row', String(index));
        const label = inputRow('part-label', 'Label', part.label, () => {
          part.label = label.value;
          updateAdvanced();
        });
        label.setAttribute('data-part-label', String(index));
        label.setAttribute('aria-label', 'Label for part ' + (index + 1));
        const selector = inputRow('part-selector', index === 0 ? '#price, main h1, .product-grid' : '.another-part', part.selector, () => {
          part.selector = selector.value;
          updateWatchBadge();
        });
        selector.setAttribute('data-part-selector', String(index));
        selector.setAttribute('aria-label', 'CSS selector for part ' + (index + 1));
        row.append(label, selector, removeButton('Remove part ' + (index + 1), () => {
          parts.splice(index, 1);
          renderParts();
          updateWatchBadge();
        }));
        partsList.append(row);
        if (focusIndex === index) {
          setTimeout(() => selector.focus(), 0);
        }
      });
      updateWatchBadge();
    }

    function renderExcludes(focusIndex) {
      excludesList.replaceChildren();
      excludes.forEach((selectorValue, index) => {
        const row = el('div', 'part-row exclude-row');
        row.setAttribute('data-exclude-row', String(index));
        row.append(el('span', 'row-bullet', ''));
        const input = inputRow('part-selector', '.ad, [data-testid="rating"]', selectorValue, () => {
          excludes[index] = input.value;
          updateExcludeBadge();
        });
        input.setAttribute('data-exclude-selector', String(index));
        input.setAttribute('aria-label', 'CSS selector to ignore ' + (index + 1));
        row.append(input, removeButton('Remove ignored part ' + (index + 1), () => {
          excludes.splice(index, 1);
          renderExcludes();
          updateExcludeBadge();
        }));
        excludesList.append(row);
        if (focusIndex === index) setTimeout(() => input.focus(), 0);
      });
      updateExcludeBadge();
    }

    function updateWatchBadge() {
      const count = parts.filter((part) => String(part.selector || '').trim()).length;
      watchBadge.textContent = count ? count + (count === 1 ? ' part' : ' parts') : 'Whole page';
      watchBadge.classList.toggle('is-empty', count === 0);
    }

    function updateExcludeBadge() {
      const count = excludes.filter((line) => String(line || '').trim()).length;
      excludeBadge.textContent = count ? count + (count === 1 ? ' ignored' : ' ignored') : 'None';
      excludeBadge.classList.toggle('is-empty', count === 0);
    }

    addPartButton.addEventListener('click', () => {
      if (parts.length >= MAX_PARTS) {
        showError('You can watch up to ' + MAX_PARTS + ' parts. Combine nearby elements into one selector.');
        return;
      }
      parts.push({ label: '', selector: '' });
      renderParts(parts.length - 1);
    });

    addExcludeButton.addEventListener('click', () => {
      if (excludes.length >= MAX_EXCLUDES) {
        showError('You can ignore up to ' + MAX_EXCLUDES + ' selectors.');
        return;
      }
      excludes.push('');
      renderExcludes(excludes.length - 1);
    });

    /* --------------------------------------------------------------- picker */

    function initialPickerMode(button) {
      if (button === pickExcludeButton) return 'ignore';
      return '';
    }

    async function openStudio(button) {
      clearError();
      const url = absoluteUrl(urlInput.value);
      if (!url) {
        showError('Enter the page address first, then pick elements.');
        urlInput.focus();
        return;
      }
      if (!bridge.pickPage) {
        showError('The page studio is unavailable in this build.');
        return;
      }
      if (pickerBusy) return;

      pickerBusy = true;
      // The studio loads the page itself; cancel a pending title lookup so the
      // same URL is not opened twice at once.
      if (titleTimer) {
        clearTimeout(titleTimer);
        titleTimer = null;
      }
      titleSeq++;
      submitButton.disabled = true;
      const label = button.querySelector('[data-picker-label]') || button;
      const idle = label.textContent;
      const buttons = [pickPartsButton, pickExcludeButton];
      buttons.forEach((node) => { node.disabled = true; });
      label.textContent = 'Opening page…';
      footNote.textContent = 'Loading the page in the studio…';

      const initial = {
        watch: parts.map((part) => String(part.selector || '').trim()).filter(Boolean),
        ignore: excludes.filter(Boolean),
        mode: initialPickerMode(button),
      };

      const result = await bridge.pickPage(url, initial).catch((error) => ({
        ok: false,
        error: String(error && error.message ? error.message : error),
      }));

      pickerBusy = false;
      submitButton.disabled = false;
      buttons.forEach((node) => { node.disabled = false; });
      label.textContent = idle;
      footNote.textContent = 'Nothing is saved until you start watching.';

      if (!panel.isConnected) return;
      if (!result || !result.ok) {
        if (result && !result.canceled) showError(result.error || 'Could not open the page studio.');
        return;
      }

      if (result.pageTitle) {
        pageTitle = String(result.pageTitle).trim();
        updateNameHint();
      }

      // An empty result is meaningful: clearing both groups in the studio resets
      // the monitor to the whole page, so replace the form state even when both
      // arrays are empty.
      const labels = new Map(parts.map((part) => [String(part.selector || '').trim(), part.label]));
      const picked = Array.isArray(result.watch) ? result.watch : [];
      parts = picked
        .map((entry) => {
          const selector = String((entry && entry.selector) || '').trim();
          const baseSelector = String((entry && entry.baseSelector) || '').trim();
          return {
            selector,
            label: labels.get(baseSelector) || labels.get(selector) || '',
          };
        })
        .filter((part) => part.selector)
        .slice(0, MAX_PARTS);
      const ignored = Array.isArray(result.ignore) ? result.ignore : [];
      excludes = ignored
        .map((entry) => String((entry && entry.selector) || '').trim())
        .filter(Boolean)
        .slice(0, MAX_EXCLUDES);
      renderParts();
      renderExcludes();

      reportStudioResult(parts.length, excludes.length);
    }

    function reportStudioResult(watchCount, ignoreCount) {
      testBox.hidden = false;
      testBox.classList.remove('is-error');
      const strong = el('strong');
      strong.textContent =
        (watchCount ? watchCount + (watchCount === 1 ? ' part watched' : ' parts watched') : 'Whole page') +
        (ignoreCount ? ' · ' + ignoreCount + ' ignored' : '');
      const copy = el('p');
      copy.textContent =
        'Selections were applied from the page studio. Choose Customize on page any time to change them.';
      testBox.replaceChildren(strong, copy);
      testBox.scrollIntoView({ block: 'end' });
    }

    pickPartsButton.addEventListener('click', () => openStudio(pickPartsButton));
    pickExcludeButton.addEventListener('click', () => openStudio(pickExcludeButton));

    /* -------------------------------------------------------------- interval */

    let updatingInterval = false;

    function paintInterval(sec) {
      intervalSec = sec;
      intervalRange.value = String(intervalToSlider(sec));
      intervalReadout.textContent = 'every ' + fmtInterval(sec);
      panel.querySelectorAll('[data-preset]').forEach((node) => {
        node.classList.toggle('is-active', Number(node.dataset.preset) === sec);
      });
    }

    function drawInterval(sec, autoUnit) {
      updatingInterval = true;
      const clamped = clampInterval(sec);
      const unit = autoUnit ? unitFor(clamped) : intervalUnit.value;
      intervalUnit.value = unit;
      const amount = clamped / UNIT_SECONDS[unit];
      intervalValue.value = String(Math.round(amount * 100) / 100);
      paintInterval(clamped);
      updatingInterval = false;
    }

    // While typing, keep the text exactly as entered. Only the slider, readout
    // and saved interval update; normalising happens on change, so typing "30"
    // seconds is never rewritten to "10" after the first key.
    function syncIntervalInput() {
      if (updatingInterval) return;
      const amount = Number(intervalValue.value);
      const unit = UNIT_SECONDS[intervalUnit.value] || 60;
      if (!Number.isFinite(amount) || amount <= 0) {
        intervalReadout.textContent = 'Enter a number';
        panel.querySelectorAll('[data-preset]').forEach((node) => node.classList.remove('is-active'));
        return;
      }
      paintInterval(clampInterval(amount * unit));
    }

    function readIntervalFromFields() {
      const amount = Number(intervalValue.value);
      const unit = UNIT_SECONDS[intervalUnit.value] || 60;
      if (!Number.isFinite(amount) || amount <= 0) return intervalSec;
      return clampInterval(amount * unit);
    }

    function commitInterval(autoUnit) {
      if (updatingInterval) return;
      drawInterval(readIntervalFromFields(), autoUnit);
    }

    intervalValue.addEventListener('input', syncIntervalInput);
    intervalValue.addEventListener('change', () => commitInterval(false));
    // The text box and unit are one control: "5" + "hours" means five hours.
    // Changing the unit keeps the typed number and reinterprets it, so the
    // fields always show exactly what will be saved.
    intervalUnit.addEventListener('change', () => drawInterval(readIntervalFromFields(), false));
    intervalRange.addEventListener('input', () => {
      const sec = sliderToInterval(intervalRange.value);
      drawInterval(sec, true);
    });
    panel.querySelectorAll('[data-preset]').forEach((node) => {
      node.addEventListener('click', () => drawInterval(Number(node.dataset.preset), true));
    });

    /* --------------------------------------------------------------- capture */

    function syncSettle(value, source) {
      const n = Math.max(0, Math.min(60, Math.round((Number(value) || 0) * 2) / 2));
      settleSec = n;
      if (source !== 'number') settleInput.value = String(n);
      if (source !== 'range') settleRange.value = String(n);
      settleReadout.textContent = (Number.isInteger(n) ? n : n.toFixed(1)) + 's';
    }

    settleInput.addEventListener('input', () => syncSettle(settleInput.value, 'number'));
    settleInput.addEventListener('change', () => syncSettle(settleInput.value, 'number'));
    settleRange.addEventListener('input', () => syncSettle(settleRange.value, 'range'));

    itemsToggle.addEventListener('change', () => {
      itemFields.hidden = !itemsToggle.checked;
      shareRow.hidden = !itemsToggle.checked;
      if (itemsToggle.checked && !parts.length) {
        parts.push({ label: '', selector: '' });
        renderParts(0);
      }
      if (itemsToggle.checked) {
        testBox.hidden = false;
        testBox.classList.remove('is-error');
        testBox.replaceChildren(
          el('strong', null, 'List mode'),
          el('p', null, 'The first selector should match one item, such as a product card. The studio can watch all similar items at once.')
        );
      }
    });

    /* -------------------------------------------------------------- advanced */

    function linesValue(input) {
      return input.value.split('\n').map((line) => line.trim()).filter(Boolean);
    }

    function updateAdvanced() {
      const count =
        linesValue(alertWordsInput).length +
        (alertPatternInput.value.trim() ? 1 : 0) +
        (Number(alertMinInput.value) > 0 ? 1 : 0) +
        linesValue(ignoreInput).length;
      advancedCount.textContent = count ? count + (count === 1 ? ' rule' : ' rules') : 'Optional';
      advancedCount.classList.toggle('is-active', count > 0);
    }
    advancedBox.addEventListener('toggle', updateAdvanced);
    [alertWordsInput, alertPatternInput, alertMinInput, ignoreInput].forEach((input) => {
      input.addEventListener('input', updateAdvanced);
    });

    /* ----------------------------------------------------------------- test */

    function formSpec() {
      const working = parts.filter((part) => String(part.selector || '').trim());
      return {
        selector: working.length ? working[0].selector.trim() : '',
        extraSelectors: working.slice(1).map(partLine).filter(Boolean),
        excludeSelectors: excludes.map((line) => String(line).trim()).filter(Boolean),
        watchMode: itemsToggle.checked ? 'items' : 'page',
        shareWalmart: itemsToggle.checked && shareToggle.checked,
        itemTitleSelector: itemTitleInput.value.trim(),
        itemPriceSelector: itemPriceInput.value.trim(),
        settleMs: Math.round(settleSec * 1000),
        scrollBeforeCapture: scrollToggle.checked,
        fullPageSnapshot: fullToggle.checked,
      };
    }

    function setBusy(busy, label) {
      testButton.disabled = busy;
      submitButton.disabled = busy;
      addPartButton.disabled = busy;
      addExcludeButton.disabled = busy;
      submitButton.textContent = busy ? label || 'Working…' : isEdit ? 'Save changes' : 'Start watching';
      panel.classList.toggle('is-busy', busy);
    }

    async function runPreview() {
      clearError();
      const url = absoluteUrl(urlInput.value);
      if (!url) {
        showError('Enter the address of the page you want to watch.');
        urlInput.focus();
        return;
      }
      if (itemsToggle.checked && !formSpec().selector) {
        showError('List mode needs a selector that matches one item, such as a product card.');
        return;
      }

      setBusy(true, 'Reading page…');
      testBox.hidden = false;
      testBox.classList.remove('is-error');
      testBox.textContent = 'Reading the page — this can take a few seconds…';
      testBox.scrollIntoView({ block: 'nearest' });

      const result = await bridge.preview(url, formSpec(), linesValue(ignoreInput)).catch((error) => ({
        ok: false,
        error: String(error && error.message ? error.message : error),
      }));
      setBusy(false);

      if (!result || !result.ok) {
        testBox.classList.add('is-error');
        testBox.textContent = (result && result.error) || 'Could not read that page.';
        return;
      }

      if (result.title) {
        pageTitle = String(result.title).trim();
        updateNameHint();
      }
      const details = [
        result.itemCount ? result.itemCount + ' items found' : result.length + ' characters captured',
      ];
      if (result.waitedMs) details.push('waited ' + Math.round(result.waitedMs / 100) / 10 + 's');
      if (result.scrolled) details.push('scrolled to the bottom');
      if (result.snapshotBytes) details.push('page archive ' + Math.max(1, Math.round(result.snapshotBytes / 1024)) + ' KB');
      else if (result.snapshotError) details.push('archive: ' + result.snapshotError);

      testBox.classList.remove('is-error');
      testBox.replaceChildren(
        el('strong', null, result.title || 'Untitled page'),
        el('p', null, shorten(result.text, 360) || 'The page loaded, but the selection is empty.'),
        el('span', 'test-size', details.join(' · '))
      );
      testBox.scrollIntoView({ block: 'end' });
      footNote.textContent = 'Preview only — nothing was saved.';
    }

    testButton.addEventListener('click', runPreview);

    /* --------------------------------------------------------------- submit */

    function absoluteUrl(raw) {
      const value = String(raw || '').trim();
      const withProtocol = /^https?:\/\//i.test(value) ? value : 'https://' + value.replace(/^\/+/, '');
      try {
        const url = new URL(withProtocol);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (!url.hostname) return '';
        return url.toString();
      } catch (_) {
        return '';
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (saving || pickerBusy) return;
      clearError();

      const url = absoluteUrl(urlInput.value);
      if (!url) {
        showError('Enter a valid http:// or https:// address.');
        urlInput.focus();
        return;
      }
      const spec = formSpec();
      if (itemsToggle.checked && !spec.selector) {
        showError('List mode needs a selector that matches one item, such as a product card.');
        const first = panel.querySelector('[data-part-selector]');
        if (first) first.focus();
        return;
      }
      if (spec.watchMode === 'items' && spec.extraSelectors.length) {
        // The backend deliberately ignores extras in item mode. Saying so here is
        // clearer than silently dropping them.
        footNote.textContent = 'List mode watches the first part only.';
      }

      saving = true;
      setBusy(true, 'Saving…');
      // A blank name is resolved from the page title by the first check. Saving
      // never waits on a network lookup, so the monitor starts immediately.
      if (!panel.isConnected) return;

      const payload = Object.assign(
        {
          name: nameInput.value.trim(),
          pageTitle: pageTitle,
          url: url,
          ignoreWords: linesValue(ignoreInput),
          conditions: {
            words: linesValue(alertWordsInput),
            pattern: alertPatternInput.value.trim(),
            minAddedChars: Math.max(0, Math.round(Number(alertMinInput.value) || 0)),
          },
          intervalSec: intervalSec,
          notify: panel.querySelector('#f-notify').checked,
          sound: panel.querySelector('#f-sound').checked,
          ignoreNumbers: panel.querySelector('#f-digits').checked,
        },
        spec
      );

      const result = isEdit
        ? await bridge.updateMonitor(monitor.id, payload).catch((error) => ({ ok: false, error: String(error) }))
        : await bridge.addMonitor(payload).catch((error) => ({ ok: false, error: String(error) }));

      saving = false;
      if (!panel.isConnected) return;
      setBusy(false);
      if (!result || !result.ok) {
        showError((result && result.error) || 'Could not save this monitor.');
        return;
      }
      close();
    });

    advancedBox.addEventListener('toggle', () => {
      advancedBox.classList.toggle('is-open', advancedBox.open);
    });

    panel.querySelectorAll('[data-close]').forEach((node) => {
      node.addEventListener('click', close);
    });

    // Preset values are only for new monitors; an existing interval of 37 min
    // stays 37 min and is not silently rounded to a preset.
    drawInterval(intervalSec, true);
    syncSettle(settleSec, 'both');
    renderParts();
    renderExcludes();
    updateNameHint();
    updateAdvanced();
    advancedBox.classList.toggle('is-open', advancedBox.open);

    if (window.DriftwatchUI && window.DriftwatchUI.open) {
      window.DriftwatchUI.open(panel);
    } else {
      const root = document.getElementById('modalRoot');
      if (root) root.replaceChildren(panel);
    }

    // Backdrop and Escape close the shared overlay without calling this form's
    // close(). Watch for removal so a page studio that is still opening cannot
    // survive a closed form.
    const modalRoot = document.getElementById('modalRoot');
    if (modalRoot) {
      const panelWatcher = new MutationObserver(() => {
        if (panel.isConnected) return;
        panelWatcher.disconnect();
        if (titleTimer) {
          clearTimeout(titleTimer);
          titleTimer = null;
        }
        titleSeq++;
        if (pickerBusy && bridge.cancelPicker) bridge.cancelPicker();
      });
      panelWatcher.observe(modalRoot, { childList: true });
    }

    setTimeout(() => urlInput.focus(), 50);
  }

  window.DriftwatchForm = { open: openMonitorForm };
})();
