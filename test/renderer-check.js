// Renders src/renderer/index.html with a stub API in a hidden window and
// asserts the watchlist rows, picker flow, item additions/price changes/removals and page copy.

const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const assert = require('node:assert');

const problems = [];

const hardStop = setTimeout(() => {
  console.error('renderer-check.js: TIMED OUT');
  app.exit(1);
}, 60000);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function evaluate(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function run() {
  await app.whenReady();

  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 1180,
    height: 820,
    webPreferences: {
      preload: path.join(__dirname, 'stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.webContents.on('console-message', (...args) => {
    const details = args[1] && typeof args[1] === 'object' ? args[1] : null;
    const level = details ? details.level : args[1];
    const message = details ? details.message : args[2];
    if (level === 'error' || level === 3) problems.push(String(message));
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await delay(700);

  // 1. one row per monitor, names and host shown
  const rows = await evaluate(win, "document.querySelectorAll('.row').length");
  assert.strictEqual(rows, 3, 'expected three monitor rows, got ' + rows);

  // 0. custom window chrome replaces the stock Windows title bar
  const chromeState = await evaluate(
    win,
    `(() => {
      const top = document.querySelector('.topbar');
      const controls = document.querySelectorAll('.window-controls .window-btn');
      const bodyStyle = getComputedStyle(document.body);
      const topStyle = getComputedStyle(top);
      return {
        controls: controls.length,
        drag: topStyle.getPropertyValue('-webkit-app-region').trim(),
        bodyRadius: bodyStyle.borderTopLeftRadius,
        topRadius: topStyle.borderTopLeftRadius,
        min: !!document.getElementById('winMin'),
        max: !!document.getElementById('winMax'),
        close: !!document.getElementById('winClose'),
      };
    })()`
  );
  assert.strictEqual(chromeState.controls, 3, 'the title bar should have minimize, maximize and close buttons');
  assert.strictEqual(chromeState.drag, 'drag', 'the top bar should be a draggable region, got ' + chromeState.drag);
  assert.strictEqual(chromeState.bodyRadius, '16px', 'the window surface should have a rounded edge');
  assert.strictEqual(chromeState.topRadius, '16px', 'the title bar should follow the rounded top edge');
  assert.ok(chromeState.min && chromeState.max && chromeState.close, 'all window controls should be present');

  await evaluate(win, "document.getElementById('winMax').click()");
  await delay(80);
  const maximizedChrome = await evaluate(
    win,
    "({ body: document.body.classList.contains('is-maximized'), button: document.getElementById('winMax').classList.contains('is-maximized'), label: document.getElementById('winMax').title })"
  );
  assert.strictEqual(maximizedChrome.body, true, 'maximize should remove the rounded window edge');
  assert.strictEqual(maximizedChrome.button, true, 'the maximize icon should switch to restore');
  assert.strictEqual(maximizedChrome.label, 'Restore', 'the maximize control should relabel itself');

  await evaluate(win, "document.getElementById('winMax').click()");
  await evaluate(win, "document.getElementById('winMin').click()");
  await evaluate(win, "document.getElementById('winClose').click()");
  await delay(100);
  const windowCalls = (await evaluate(win, 'window.api.getCalls()')).filter((call) => call.type.startsWith('window-'));
  assert.deepStrictEqual(
    windowCalls.map((call) => call.type),
    ['window-max', 'window-max', 'window-min', 'window-close'],
    'custom window controls should reach the desktop bridge'
  );
  assert.strictEqual(await evaluate(win, "document.body.classList.contains('is-maximized')"), false, 'restore should bring the rounded edge back');

  const names = await evaluate(win, "Array.from(document.querySelectorAll('.row-name')).map((n) => n.textContent.trim()).join('|')");
  assert.ok(names.includes('Ticket page'), 'row should show the monitor name: ' + names);
  const hosts = await evaluate(win, "Array.from(document.querySelectorAll('.row-meta .host')).map((n) => n.textContent).join('|')");
  assert.ok(hosts.includes('example.com/tickets'), 'row should show the source host: ' + hosts);

  // 2. the row preview shows added text only (no removed spans)
  const rowPreview = await evaluate(
    win,
    `(() => {
      const row = document.querySelectorAll('.row')[0];
      return {
        add: Array.from(row.querySelectorAll('.row-preview .add')).map((n) => n.textContent).join(''),
        del: row.querySelectorAll('.row-preview .del').length,
      };
    })()`
  );
  assert.ok(rowPreview.add.includes('45'), 'added text should be highlighted: ' + rowPreview.add);
  assert.strictEqual(rowPreview.del, 0, 'row preview should not show removals');

  const partTags = await evaluate(
    win,
    "Array.from(document.querySelectorAll('.row')[0].querySelectorAll('.part-tag')).map((n) => n.textContent)"
  );
  assert.deepStrictEqual(partTags, ['Price'], 'only the changed labelled part should be named: ' + JSON.stringify(partTags));

  const filterChips = await evaluate(win, "document.querySelectorAll('.row')[0].querySelectorAll('.filter-chip').length");
  assert.strictEqual(filterChips, 1, 'a monitor with alert rules should show the rules chip');

  // 2b. an item-list monitor reports new items by name instead of a text diff
  const itemPreview = await evaluate(
    win,
    `(() => {
      const row = document.querySelectorAll('.row')[2];
      return {
        lines: Array.from(row.querySelectorAll('.row-preview .item-line')).map((n) => n.textContent.trim()),
        itemDiff: row.querySelector('.row-preview').classList.contains('is-item-diff'),
        chips: Array.from(row.querySelectorAll('.row-meta .filter-chip')).map((n) => n.textContent),
        excluded: Array.from(row.querySelectorAll('.row-meta .ignore-chip')).map((n) => n.textContent),
        partsChips: row.querySelectorAll('.parts-chip').length,
      };
    })()`
  );
  assert.deepStrictEqual(
    itemPreview.lines,
    ['NEWWidget E — $12', 'PRICEWidget A — $45 (was $42)', 'REMOVEDWidget C — $9'],
    'new, updated, and removed products should all be shown: ' + JSON.stringify(itemPreview.lines)
  );
  assert.strictEqual(itemPreview.itemDiff, true, 'the compact item-diff layout should override the text preview line clamp');
  assert.deepStrictEqual(itemPreview.chips, ['items'], 'item mode should be labelled');
  assert.deepStrictEqual(itemPreview.excluded, ['1 excluded'], 'exclusions should be shown');
  assert.strictEqual(itemPreview.partsChips, 0, 'extra parts are ignored in item mode, so no parts chip');

  // 3. the switch pauses through the API
  await evaluate(win, "document.querySelector('.row .switch input').click()");
  await delay(200);
  const afterSwitch = await evaluate(win, 'window.api.getCalls()');
  assert.ok(
    afterSwitch.some((call) => call.type === 'update' && call.patch && call.patch.paused === true),
    'flipping the switch should pause the monitor'
  );

  // 4. the interval can be changed from the row
  await evaluate(
    win,
    `(() => {
      const select = document.querySelector('.row .row-interval');
      select.value = '900';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`
  );
  await delay(200);
  const afterInterval = await evaluate(win, 'window.api.getCalls()');
  assert.ok(
    afterInterval.some((call) => call.type === 'update' && call.patch && call.patch.intervalSec === 900),
    'changing the row interval should save it'
  );

  // 5. clicking the name opens the page
  await evaluate(win, "document.querySelector('.row-name').click()");
  await delay(150);
  const afterOpen = await evaluate(win, 'window.api.getCalls()');
  assert.ok(
    afterOpen.some((call) => call.type === 'open' && call.url === 'https://example.com/tickets'),
    'name click should open the monitored URL'
  );

  // 6. pause-all banner + resume
  const bannerVisible = await evaluate(win, "!document.getElementById('pausedBanner').hidden");
  assert.strictEqual(bannerVisible, true, 'pause-all banner should be visible');
  await evaluate(win, "document.getElementById('resumeAllBtn').click()");
  await delay(250);
  assert.strictEqual(await evaluate(win, "document.getElementById('pausedBanner').hidden"), true);

  // 7. the rebuilt form: merged watch parts, any-number interval, capture defaults
  await evaluate(win, "document.getElementById('addBtn').click()");
  await delay(300);

  const formInfo = await evaluate(
    win,
    `(() => {
      const panel = document.querySelector('.monitor-modal');
      const form = panel && panel.querySelector('.monitor-form');
      if (!form) return null;
      const body = form.querySelector('.monitor-body');
      const foot = form.querySelector('.monitor-foot');
      return {
        fields: ['#f-name', '#f-url', '#f-ignore', '#f-alert-words', '#f-alert-pattern', '#f-alert-min', '#f-notify', '#f-sound', '#f-digits', '#f-settle', '#f-settle-range', '#f-scroll', '#f-full', '#f-interval-value', '#f-interval-unit', '#f-interval-range', '#f-items', '#f-share-walmart'].every((s) => !!form.querySelector(s)),
        merged: !form.querySelector('#f-selector') && !form.querySelector('#f-extra') && !form.querySelector('#f-exclude'),
        pickers: !!form.querySelector('[data-pick-parts]') && !!form.querySelector('[data-pick-exclude]'),
        footerOutsideScroll: !!foot && !foot.closest('.monitor-body'),
        bodyScrolls: getComputedStyle(body).overflowY,
        wait: form.querySelector('#f-settle').value,
        waitRange: form.querySelector('#f-settle-range').value,
        scroll: form.querySelector('#f-scroll').checked,
        full: form.querySelector('#f-full').checked,
        intervalValue: form.querySelector('#f-interval-value').value,
        intervalUnit: form.querySelector('#f-interval-unit').value,
        oldIntervalSelect: !!form.querySelector('#f-interval'),
        soundLabel: (form.querySelector('#f-sound').closest('.option-row') || {}).textContent || '',
        wholePage: (form.querySelector('#watch-badge') || {}).textContent || '',
        ignoreActionsVisible: (() => {
          const actions = form.querySelector('.ignore-panel .part-actions');
          if (!actions) return false;
          return actions.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1;
        })(),
      };
    })()`
  );
  assert.ok(formInfo, 'add-monitor form should open');
  assert.strictEqual(formInfo.fields, true, 'form should contain every settings field');
  assert.strictEqual(formInfo.merged, true, 'the old selector, extra and exclude textareas should be merged into one parts UI');
  assert.strictEqual(formInfo.pickers, true, 'form should offer watch and ignore pickers');
  assert.strictEqual(formInfo.footerOutsideScroll, true, 'the footer must sit outside the scrolling body so the last field is not clipped');
  assert.strictEqual(formInfo.bodyScrolls, 'auto', 'the form body should be the scroll container');
  assert.strictEqual(formInfo.wait, '5', 'the wait should default to 5 seconds');
  assert.strictEqual(formInfo.waitRange, '5', 'the wait slider should start at 5 seconds');
  assert.strictEqual(formInfo.scroll, true, 'scroll to the bottom should be on by default');
  assert.strictEqual(formInfo.full, true, 'keeping the page style should be on by default');
  assert.strictEqual(formInfo.intervalValue, '5', 'the default interval should be five');
  assert.strictEqual(formInfo.intervalUnit, 'min', 'five minutes should be shown in minutes');
  assert.strictEqual(formInfo.oldIntervalSelect, false, 'the interval dropdown should be gone');
  assert.ok(/ding/i.test(formInfo.soundLabel), 'the sound option should be labelled clearly');
  assert.ok(/whole page/i.test(formInfo.wholePage), 'an empty parts list should be described as watching the whole page');
  assert.strictEqual(formInfo.ignoreActionsVisible, true, 'the Never watch actions should be visible without scrolling at the default window size');

  await evaluate(win, "document.querySelector('.monitor-modal form button[type=submit]').click()");
  await delay(200);
  const validation = await evaluate(
    win,
    `(() => { const box = document.querySelector('.monitor-foot .form-error'); return box && !box.hidden ? box.textContent : ''; })()`
  );
  assert.ok(validation.length > 0, 'empty URL should be rejected');

  // Entering a URL looks up the title but never opens a window by itself.
  await evaluate(win, "document.querySelector('#f-url').value = 'https://www.walmart.com/search?q=lego'");
  await evaluate(win, "document.querySelector('#f-url').dispatchEvent(new Event('input', { bubbles: true }))");
  await evaluate(win, "document.querySelector('#f-url').dispatchEvent(new Event('change', { bubbles: true }))");
  await delay(900);
  const titleState = await evaluate(
    win,
    `(() => ({ hint: (document.querySelector('#name-hint') || {}).textContent || '' }))()`
  );
  assert.ok(/Example page title/.test(titleState.hint), 'the page title should be discovered for a blank name: ' + titleState.hint);
  const beforePick = (await evaluate(win, 'window.api.getCalls()')).filter((call) => call.type === 'pick-page');
  assert.strictEqual(beforePick.length, 0, 'typing a URL must not auto-open the slow picker');

  // The page studio is explicit, and brings back watch + ignore parts together.
  await evaluate(win, "document.querySelector('[data-pick-parts]').click()");
  await delay(500);
  const picked = await evaluate(
    win,
    `(() => ({
      parts: Array.from(document.querySelectorAll('[data-part-row]')).map((row) => ({
        label: row.querySelector('[data-part-label]').value,
        selector: row.querySelector('[data-part-selector]').value,
      })),
      excludes: Array.from(document.querySelectorAll('[data-exclude-selector]')).map((input) => input.value),
      watchBadge: (document.querySelector('#watch-badge') || {}).textContent || '',
      excludeBadge: (document.querySelector('#exclude-badge') || {}).textContent || '',
      result: (document.querySelector('.test-result') || {}).textContent || '',
    }))()`
  );
  assert.deepStrictEqual(
    picked.parts.map((part) => part.selector),
    ['#price', '.stock'],
    'both watched parts should be in the merged list: ' + JSON.stringify(picked.parts)
  );
  assert.deepStrictEqual(picked.excludes, ['.sponsored'], 'the ignored part should come back from the same studio');
  assert.strictEqual(picked.watchBadge, '2 parts', 'the watch badge should count the merged list');
  assert.strictEqual(picked.excludeBadge, '1 ignored', 'the ignore badge should count exclusions');
  assert.ok(/2 parts watched/.test(picked.result) && /1 ignored/.test(picked.result), 'the studio result should be summarised: ' + picked.result);

  const pickCalls = (await evaluate(win, 'window.api.getCalls()')).filter((call) => call.type === 'pick-page');
  assert.strictEqual(pickCalls.length, 1, 'one studio call should be made');
  assert.strictEqual(pickCalls[0].url, 'https://www.walmart.com/search?q=lego', 'the studio should receive the page URL');
  assert.deepStrictEqual(pickCalls[0].initial.watch, [], 'a new monitor should seed the studio with no watched parts');
  assert.deepStrictEqual(pickCalls[0].initial.ignore, [], 'a new monitor should seed the studio with no ignored parts');

  // Rename the extra part and swap the ignored selector through the same rows.
  await evaluate(win, "document.querySelector('[data-part-label=\"1\"]').value = 'Stock'");
  await evaluate(win, "document.querySelector('[data-part-label=\"1\"]').dispatchEvent(new Event('input', { bubbles: true }))");
  await evaluate(win, "document.querySelector('[data-exclude-selector=\"0\"]').value = '.ad'");
  await evaluate(win, "document.querySelector('[data-exclude-selector=\"0\"]').dispatchEvent(new Event('input', { bubbles: true }))");
  assert.strictEqual(await evaluate(win, "document.querySelector('#exclude-badge').textContent"), '1 ignored', 'the ignore count should survive an edit');

  // Type through an intermediate value: the field must not rewrite "3" to "10"
  // before the second key arrives. Each input event sees the value a real
  // keystroke would leave behind.
  const typedInterval = await evaluate(
    win,
    `(() => {
      const unit = document.querySelector('#f-interval-unit');
      const value = document.querySelector('#f-interval-value');
      const readout = document.querySelector('#interval-readout');
      unit.value = 'sec';
      unit.dispatchEvent(new Event('change', { bubbles: true }));
      value.value = '';
      value.dispatchEvent(new Event('input', { bubbles: true }));
      const states = [];
      for (const text of ['3', '30', '45']) {
        value.value = text;
        value.dispatchEvent(new Event('input', { bubbles: true }));
        states.push({ value: value.value, readout: readout.textContent });
      }
      value.value = '3';
      value.dispatchEvent(new Event('input', { bubbles: true }));
      value.dispatchEvent(new Event('change', { bubbles: true }));
      const clamped = { value: value.value, readout: readout.textContent };
      unit.value = 'min';
      unit.dispatchEvent(new Event('change', { bubbles: true }));
      return { states, clamped };
    })()`
  );
  assert.deepStrictEqual(
    typedInterval.states.map((entry) => entry.value),
    ['3', '30', '45'],
    'the interval text box must keep the typed digits: ' + JSON.stringify(typedInterval.states)
  );
  assert.strictEqual(typedInterval.states[1].readout, 'every 30 sec', 'the readout should follow intermediate typing');
  assert.strictEqual(typedInterval.states[2].readout, 'every 45 sec', 'the readout should follow the final digit');
  assert.deepStrictEqual(
    typedInterval.clamped,
    { value: '10', readout: 'every 10 sec' },
    'leaving a below-minimum value should normalise it: ' + JSON.stringify(typedInterval.clamped)
  );

  // Every number works, and the slider is a real second control for the same value.
  await evaluate(
    win,
    "(() => { const value = document.querySelector('#f-interval-value'); value.value = '7'; value.dispatchEvent(new Event('input', { bubbles: true })); })()"
  );
  const customInterval = await evaluate(
    win,
    `(() => ({
      readout: document.querySelector('#interval-readout').textContent,
      range: document.querySelector('#f-interval-range').value,
    }))()`
  );
  assert.strictEqual(customInterval.readout, 'every 7 min', 'a non-preset number should be shown: ' + customInterval.readout);
  const unitState = await evaluate(
    win,
    `(() => {
      const unit = document.querySelector('#f-interval-unit');
      unit.value = 'hour';
      unit.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        value: document.querySelector('#f-interval-value').value,
        unit: unit.value,
        readout: document.querySelector('#interval-readout').textContent,
      };
    })()`
  );
  assert.strictEqual(unitState.value, '7', 'changing the unit should keep the typed number');
  assert.strictEqual(unitState.unit, 'hour', 'the unit should change');
  assert.ok(/every 7 h/.test(unitState.readout), 'the readout should show seven hours: ' + unitState.readout);
  await evaluate(
    win,
    "(() => { const unit = document.querySelector('#f-interval-unit'); unit.value = 'min'; unit.dispatchEvent(new Event('change', { bubbles: true })); })()"
  );
  assert.strictEqual(
    await evaluate(win, "document.querySelector('#interval-readout').textContent"),
    'every 7 min',
    'switching back should restore the same number in minutes'
  );
  await evaluate(
    win,
    "(() => { const range = document.querySelector('#f-interval-range'); range.value = '900'; range.dispatchEvent(new Event('input', { bubbles: true })); })()"
  );
  const sliderState = await evaluate(
    win,
    `(() => ({
      value: document.querySelector('#f-interval-value').value,
      unit: document.querySelector('#f-interval-unit').value,
      readout: document.querySelector('#interval-readout').textContent,
    }))()`
  );
  assert.ok(Number(sliderState.value) > 0 && /every /.test(sliderState.readout), 'the slider should drive the interval: ' + JSON.stringify(sliderState));

  // Back to 7 minutes for the payload, then change capture and alert settings.
  await evaluate(
    win,
    "(() => { const unit = document.querySelector('#f-interval-unit'); unit.value = 'min'; unit.dispatchEvent(new Event('change', { bubbles: true })); const value = document.querySelector('#f-interval-value'); value.value = '7'; value.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#f-items').click(); })()"
  );
  assert.strictEqual(await evaluate(win, "document.querySelector('.item-fields').hidden"), false, 'list mode should reveal its item selectors');
  assert.strictEqual(await evaluate(win, "document.querySelector('#f-share-walmart-row').hidden"), false, 'list mode should reveal the explicit Walmart share choice');
  await evaluate(win, "document.querySelector('#f-share-walmart').click()");
  await evaluate(
    win,
    "(() => { const settle = document.querySelector('#f-settle'); settle.value = '2'; settle.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#f-full').click(); })()"
  );
  const captureState = await evaluate(
    win,
    `(() => ({
      wait: document.querySelector('#f-settle').value,
      waitRange: document.querySelector('#f-settle-range').value,
      readout: document.querySelector('#settle-readout').textContent,
      scroll: document.querySelector('#f-scroll').checked,
      full: document.querySelector('#f-full').checked,
    }))()`
  );
  assert.strictEqual(captureState.wait, '2', 'the wait text box should accept a typed value');
  assert.strictEqual(captureState.waitRange, '2', 'the wait slider should follow the text box');
  assert.strictEqual(captureState.readout, '2s', 'the wait readout should follow too');
  assert.strictEqual(captureState.scroll, true, 'scroll should stay on unless turned off');
  assert.strictEqual(captureState.full, false, 'the page-style toggle should be able to turn off');

  await evaluate(win, "document.querySelector('#f-alert-words').value = 'lego'");
  await evaluate(win, "document.querySelector('#f-alert-words').dispatchEvent(new Event('input', { bubbles: true }))");
  await evaluate(win, "document.querySelector('#f-alert-pattern').value = 'in stock'");
  await evaluate(win, "document.querySelector('#f-alert-min').value = '3'");
  await evaluate(win, "document.querySelector('#f-ignore').value = '2 minutes ago'");
  await evaluate(win, "document.querySelector('#f-alert-min').dispatchEvent(new Event('input', { bubbles: true }))");
  assert.ok(
    /3 rules|4 rules/.test(await evaluate(win, "document.querySelector('#advanced-count').textContent")),
    'advanced rules should be counted'
  );
  await evaluate(win, "document.querySelector('#f-item-title').value = 'h2'");
  await evaluate(win, "document.querySelector('#f-item-price').value = '.price'");

  // Test sends the same fields the saved monitor will use.
  await evaluate(win, "document.querySelector('[data-test]').click()");
  await delay(600);
  const previewCall = (await evaluate(win, 'window.api.getCalls()')).filter((call) => call.type === 'preview').pop();
  assert.ok(previewCall, 'Test should request a preview');
  assert.strictEqual(previewCall.selector.selector, '#price', 'preview should carry the first watched part');
  assert.deepStrictEqual(previewCall.selector.extraSelectors, ['Stock: .stock'], 'preview should carry labelled extra parts');
  assert.strictEqual(previewCall.selector.watchMode, 'items', 'preview should carry list mode');
  assert.strictEqual(previewCall.selector.shareWalmart, true, 'preview should include the opted-in Walmart share setting');
  assert.deepStrictEqual(previewCall.selector.excludeSelectors, ['.ad'], 'preview should carry exclusions');
  assert.strictEqual(previewCall.selector.settleMs, 2000, 'preview should carry the typed wait time');
  assert.strictEqual(previewCall.selector.scrollBeforeCapture, true, 'preview should carry the scroll option');
  assert.strictEqual(previewCall.selector.fullPageSnapshot, false, 'preview should carry the page-style option');
  const testText = await evaluate(win, "(document.querySelector('.test-result') || {}).textContent || ''");
  assert.ok(/waited 1\.2s/.test(testText), 'Test should report its wait: ' + testText);
  assert.ok(/page archive 2 KB/.test(testText), 'Test should report the archive size: ' + testText);

  // The footer must never cover the final block, even at maximum scroll.
  const maxScroll = await evaluate(
    win,
    `(() => {
      const body = document.querySelector('.monitor-modal .monitor-body');
      const foot = document.querySelector('.monitor-modal .monitor-foot');
      const last = document.querySelector('.monitor-modal .test-result');
      body.scrollTop = body.scrollHeight;
      const bodyRect = body.getBoundingClientRect();
      const footRect = foot.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      return {
        atBottom: Math.abs(body.scrollTop + body.clientHeight - body.scrollHeight) <= 1,
        lastBottom: Math.round(lastRect.bottom),
        bodyBottom: Math.round(bodyRect.bottom),
        footTop: Math.round(footRect.top),
        footBottom: Math.round(footRect.bottom),
        viewport: innerHeight,
      };
    })()`
  );
  assert.strictEqual(maxScroll.atBottom, true, 'the form body should reach its maximum scroll');
  assert.ok(maxScroll.lastBottom <= maxScroll.footTop + 1, 'the last block must sit above the footer: ' + JSON.stringify(maxScroll));
  assert.ok(maxScroll.footBottom <= maxScroll.viewport + 1, 'the footer must stay inside the window');

  // At the minimum supported window width the form must stay usable without
  // horizontal overflow, and its footer must still fit on screen.
  win.setContentSize(760, 560);
  await delay(250);
  const narrow = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.monitor-modal');
      const body = document.querySelector('.monitor-modal .monitor-body');
      const foot = document.querySelector('.monitor-modal .monitor-foot');
      body.scrollTop = body.scrollHeight;
      const last = document.querySelector('.monitor-modal .test-result');
      const modalRect = modal.getBoundingClientRect();
      const footRect = foot.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      return {
        modalLeft: Math.round(modalRect.left),
        modalRight: Math.round(modalRect.right),
        modalBottom: Math.round(modalRect.bottom),
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
        lastBottom: Math.round(lastRect.bottom),
        footTop: Math.round(footRect.top),
        footBottom: Math.round(footRect.bottom),
        viewportW: innerWidth,
        viewportH: innerHeight,
      };
    })()`
  );
  assert.ok(narrow.modalLeft >= 0 && narrow.modalRight <= narrow.viewportW + 1, 'the narrow modal should fit the window: ' + JSON.stringify(narrow));
  assert.strictEqual(narrow.bodyOverflowX, false, 'the narrow body should not overflow sideways');
  assert.ok(narrow.lastBottom <= narrow.footTop + 1, 'the last block should clear the footer when narrow: ' + JSON.stringify(narrow));
  assert.ok(narrow.footBottom <= narrow.viewportH + 1, 'the narrow footer should stay on screen: ' + JSON.stringify(narrow));
  win.setContentSize(1180, 820);
  await delay(250);

  await evaluate(win, "document.querySelector('.monitor-modal form button[type=submit]').click()");
  await delay(450);

  const addCall = (await evaluate(win, 'window.api.getCalls()')).filter((call) => call.type === 'add').pop();
  assert.ok(addCall, 'submitting the form should add a monitor');
  assert.strictEqual(addCall.spec.name, '', 'a blank name is left for the main process to fill from the page title');
  assert.strictEqual(addCall.spec.pageTitle, 'Example page title', 'the discovered page title should travel with the save');
  assert.strictEqual(addCall.spec.selector, '#price', 'the first watched part should be the main selector');
  assert.deepStrictEqual(addCall.spec.extraSelectors, ['Stock: .stock'], 'the remaining watched parts should be labelled extras');
  assert.deepStrictEqual(addCall.spec.excludeSelectors, ['.ad'], 'exclusions should be saved');
  assert.deepStrictEqual(addCall.spec.conditions.words, ['lego'], 'alert words should be sent: ' + JSON.stringify(addCall.spec.conditions));
  assert.strictEqual(addCall.spec.conditions.pattern, 'in stock', 'alert pattern should be sent');
  assert.strictEqual(addCall.spec.conditions.minAddedChars, 3, 'minimum characters should be sent');
  assert.deepStrictEqual(addCall.spec.ignoreWords, ['2 minutes ago'], 'ignored phrases should be sent');
  assert.strictEqual(addCall.spec.watchMode, 'items', 'list mode should be sent');
  assert.strictEqual(addCall.spec.shareWalmart, true, 'the explicit Walmart sharing choice should be saved');
  assert.strictEqual(addCall.spec.itemTitleSelector, 'h2', 'item title selector should be sent');
  assert.strictEqual(addCall.spec.itemPriceSelector, '.price', 'item price selector should be sent');
  assert.strictEqual(addCall.spec.settleMs, 2000, 'the typed wait time should be saved');
  assert.strictEqual(addCall.spec.scrollBeforeCapture, true, 'the scroll option should be saved');
  assert.strictEqual(addCall.spec.fullPageSnapshot, false, 'the page-style option should be saved');
  assert.strictEqual(addCall.spec.intervalSec, 420, 'an arbitrary interval should be saved as seconds');
  assert.strictEqual(await evaluate(win, "!!document.querySelector('.monitor-modal')"), false, 'saving should close the form');

  await evaluate(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await delay(200);

  // 9. history opens as a scrollable page snapshot with its own navigation
  await evaluate(win, "document.querySelector('.row-actions .link-btn').click()");
  await delay(700);

  const snapshotState = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.history-modal');
      if (!modal) return null;
      const frame = modal.querySelector('iframe.page-copy');
      const activeTab = modal.querySelector('.view-tabs .tab.is-active');
      const buttons = modal.querySelectorAll('.snap-nav .snap-btn');
      return {
        hasFrame: !!frame,
        sandbox: frame ? frame.getAttribute('sandbox') || '' : '',
        srcdoc: frame ? frame.srcdoc || '' : '',
        activeTab: activeTab ? activeTab.textContent.trim() : '',
        position: (modal.querySelector('.snap-position') || {}).textContent || '',
        newerDisabled: buttons.length === 2 ? buttons[0].disabled : null,
        olderDisabled: buttons.length === 2 ? buttons[1].disabled : null,
        railCount: (modal.querySelector('.rail-count') || {}).textContent || '',
        rows: modal.querySelectorAll('.version-rail .version').length,
      };
    })()`
  );
  assert.ok(snapshotState, 'history modal should open');
  assert.strictEqual(snapshotState.hasFrame, true, 'history should show a page snapshot first');
  assert.strictEqual(snapshotState.activeTab, 'Snapshot', 'snapshot should be the default tab');
  assert.ok(/1 of 2/.test(snapshotState.position), 'snapshot position should be shown: ' + snapshotState.position);
  assert.ok(/allow-popups/.test(snapshotState.sandbox), 'snapshot links need to be allowed to open in the browser');
  assert.ok(snapshotState.srcdoc.includes('target="_blank"'), 'snapshot links should target a new window');
  assert.ok(snapshotState.srcdoc.includes('<base href="https://example.com/tickets"'), 'snapshot needs the page base URL');
  assert.ok(snapshotState.srcdoc.includes('Widget B'), 'snapshot should contain the stored page markup');
  assert.ok(snapshotState.srcdoc.includes('class="card" data-dw="new"'), 'snapshot should outline new blocks');
  assert.ok(snapshotState.srcdoc.includes('.dw-part > * { display: block; }'), 'inline selector matches need block layout in a snapshot');
  assert.strictEqual(snapshotState.newerDisabled, true, 'the newest snapshot cannot go newer');
  assert.strictEqual(snapshotState.olderDisabled, false, 'there is an older snapshot to visit');
  assert.strictEqual(snapshotState.rows, 2, 'the snapshot rail should list every copy: ' + snapshotState.railCount);
  assert.ok(/2 copies/.test(snapshotState.railCount), 'the rail should count saved copies: ' + snapshotState.railCount);

  // A background state broadcast must not reload the snapshot under the reader.
  await evaluate(win, "window.__snapshotFrame = document.querySelector('.history-modal iframe.page-copy')");
  await evaluate(win, 'window.api.setPausedAll(false)');
  await delay(500);
  const stableState = await evaluate(
    win,
    `(() => ({
      sameFrame: document.querySelector('.history-modal iframe.page-copy') === window.__snapshotFrame,
      position: (document.querySelector('.history-modal .snap-position') || {}).textContent || '',
    }))()`
  );
  assert.strictEqual(stableState.sameFrame, true, 'a background state update must not replace the snapshot iframe');
  assert.ok(/1 of 2/.test(stableState.position), 'a background state update must keep the selected snapshot');

  // it can walk to the older copy with the arrow button and back with ←
  await evaluate(win, "document.querySelectorAll('.history-modal .snap-nav .snap-btn')[1].click()");
  await delay(700);
  const olderSnapshot = await evaluate(
    win,
    `(() => ({
      position: (document.querySelector('.history-modal .snap-position') || {}).textContent || '',
      srcdoc: (document.querySelector('.history-modal iframe.page-copy') || {}).srcdoc || '',
    }))()`
  );
  assert.ok(/2 of 2/.test(olderSnapshot.position), 'the older snapshot should be selected: ' + olderSnapshot.position);
  assert.ok(olderSnapshot.srcdoc.includes('Widget C'), 'the older snapshot should show its own markup');
  await evaluate(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
  await delay(700);
  assert.ok(
    /1 of 2/.test(await evaluate(win, "document.querySelector('.history-modal .snap-position').textContent")),
    'left arrow should walk back to the newer snapshot'
  );

  // the diff view is still one tab away
  await evaluate(
    win,
    "Array.from(document.querySelectorAll('.history-modal .view-tabs .tab')).find((tab) => tab.textContent.trim() === 'Changes').click()"
  );
  await delay(400);

  const changesView = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.history-modal');
      if (!modal) return null;
      return {
        ins: Array.from(modal.querySelectorAll('.diff .ins')).map((n) => n.textContent).join(''),
        dels: modal.querySelectorAll('.diff .del').length,
        stats: (modal.querySelector('.diff-stats') || {}).textContent || '',
        hasTabs: modal.querySelectorAll('.view-tabs .tab').length,
        paneAnimation: getComputedStyle(modal.querySelector('.snapshot-pane')).animationName,
      };
    })()`
  );
  assert.ok(changesView, 'history modal should open');
  assert.ok(changesView.ins.includes('45'), 'added text should be highlighted: ' + changesView.ins);
  assert.strictEqual(changesView.dels, 0, 'removals should be hidden by default');
  assert.ok(/added/.test(changesView.stats), 'stats should mention added characters');
  assert.strictEqual(changesView.hasTabs, 2, 'history should offer Snapshot and Changes views');
  assert.strictEqual(changesView.paneAnimation, 'dw-pane-in', 'switching views should animate the pane');

  // turning on "Show removed" reveals the removals
  await evaluate(win, "document.querySelector('.removed-toggle input').click()");
  await delay(300);
  const removedShown = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.history-modal');
      return {
        dels: Array.from(modal.querySelectorAll('.diff .del')).map((n) => n.textContent).join(''),
        stats: (modal.querySelector('.diff-stats') || {}).textContent || '',
      };
    })()`
  );
  assert.ok(removedShown.dels.includes('42'), 'removed text should appear when asked: ' + removedShown.dels);
  assert.ok(/removed/.test(removedShown.stats), 'removed stats should appear too');

  // 10. the snapshot marks new blocks and changed words on the stored markup
  await evaluate(
    win,
    "Array.from(document.querySelectorAll('.history-modal .view-tabs .tab')).find((tab) => tab.textContent.trim() === 'Snapshot').click()"
  );
  await delay(900);

  const copyState = await evaluate(
    win,
    `(() => {
      const frame = document.querySelector('.history-modal iframe.page-copy');
      if (!frame) return null;
      return { srcdoc: frame.srcdoc || '' };
    })()`
  );
  assert.ok(copyState, 'snapshot iframe should exist');
  const copyBody = copyState.srcdoc.slice(copyState.srcdoc.indexOf('<body>'));
  assert.strictEqual(
    (copyBody.match(/data-dw="new"/g) || []).length,
    1,
    'only the genuinely new card should be outlined, not the whole part wrapper'
  );
  assert.ok(copyState.srcdoc.includes('<span data-dw="word">'), 'a changed price should mark only the added words');
  assert.ok(copyState.srcdoc.includes('$45'), 'the new price should appear in the snapshot');
  assert.ok(copyState.srcdoc.includes('Widget B'), 'snapshot should contain the captured markup');
  assert.ok(
    copyState.srcdoc.includes('<base href="https://example.com/tickets" target="_blank">'),
    'snapshot needs a base URL and a new-window target for clicks'
  );
  // A saved full-page archive is used instead of the watched-part fallback.
  await evaluate(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  const closingModal = await evaluate(
    win,
    "({ locked: document.body.classList.contains('modal-open'), overlay: !!document.querySelector('.overlay.is-closing') })"
  );
  assert.strictEqual(closingModal.locked, true, 'the page should stay locked while the dialog fades out');
  assert.strictEqual(closingModal.overlay, true, 'the outgoing overlay should still be visible during its exit');
  await delay(300);
  assert.strictEqual(
    await evaluate(win, "document.body.classList.contains('modal-open')"),
    false,
    'the page should unlock after the dialog is gone'
  );
  await evaluate(win, "document.querySelectorAll('.row')[2].querySelector('.row-actions .link-btn').click()");
  await delay(700);
  const fullPageState = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.history-modal');
      const frame = modal && modal.querySelector('iframe.page-copy');
      return {
        mode: (modal && modal.querySelector('.snap-mode') || {}).textContent || '',
        srcdoc: frame ? frame.srcdoc || '' : '',
        tip: (modal && modal.querySelector('.snapshot-tip') || {}).textContent || '',
      };
    })()`
  );
  assert.strictEqual(fullPageState.mode, 'Full page', 'a stored page archive should be labelled');
  assert.ok(fullPageState.srcdoc.includes('Whole page snapshot'), 'the full-page archive should be rendered');
  assert.ok(fullPageState.srcdoc.includes('<style>'), 'the archived page should keep its own CSS');
  assert.ok(!fullPageState.srcdoc.includes('<script'), 'the archived page must not run scripts');
  assert.ok(/Page scripts are disabled/.test(fullPageState.tip), 'the snapshot should explain that scripts are disabled');

  // A later failed capture must be called out even while an older full archive
  // remains visible. The status update arrives through the lightweight state,
  // so this also checks that it is merged over the already-fetched archive.
  await evaluate(win, "window.api.setSnapshotError('The page froze while its archive was being copied.')");
  await delay(300);
  const failedState = await evaluate(
    win,
    `(() => {
      const modal = document.querySelector('.history-modal');
      return {
        mode: (modal && modal.querySelector('.snap-mode') || {}).textContent || '',
        tip: (modal && modal.querySelector('.snapshot-tip') || {}).textContent || '',
      };
    })()`
  );
  assert.strictEqual(failedState.mode, 'Full page', 'the older healthy archive should still be labelled');
  assert.ok(/Latest page capture failed/.test(failedState.tip), 'a failed newest capture must be visible: ' + failedState.tip);
  assert.ok(/showing an earlier page copy/.test(failedState.tip), 'the reader should know the archive is older: ' + failedState.tip);

  // Closing history releases the arrow-key shortcut and the refresh hook.
  await evaluate(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await delay(300);
  assert.strictEqual(await evaluate(win, "!!document.querySelector('.history-modal')"), false, 'Escape should close history');
  const arrowPrevented = await evaluate(
    win,
    "(() => { const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true, bubbles: true }); document.dispatchEvent(event); return event.defaultPrevented; })()"
  );
  assert.strictEqual(arrowPrevented, false, 'closing history must release the arrow-key shortcut');

  // The Community modal uses a narrow preload API; bearer tokens stay in the main process.
  await evaluate(win, "document.getElementById('communityBtn').click()");
  await delay(80);
  const communityModal = await evaluate(win, `(() => {
    const modal = document.querySelector('.community-account-modal');
    return modal ? {
      title: modal.querySelector('#communityTitle').textContent,
      siteField: !!modal.querySelector('input[type="url"]'),
      identifier: !!modal.querySelector('input[autocomplete="username"]'),
      password: !!modal.querySelector('input[type="password"]'),
      remember: !!modal.querySelector('.community-remember input[type="checkbox"]'),
    } : null;
  })()`);
  assert.deepStrictEqual(communityModal, {
    title: 'Driftwatch Community', siteField: true, identifier: true, password: true, remember: true,
  }, 'the Community modal should expose site, sign-in, and remember-me controls');
  await evaluate(win, "document.querySelector('.community-account-modal .icon-btn').click()");
  await delay(300);

  // 11. no renderer errors were logged while doing all of that
  assert.deepStrictEqual(problems, [], 'renderer logged errors: ' + problems.join(' | '));

  console.log('renderer-check.js: ALL UI CHECKS PASSED');
  clearTimeout(hardStop);
  app.exit(0);
}

run().catch((err) => {
  console.error('renderer-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  app.exit(1);
});
