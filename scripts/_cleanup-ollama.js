// One-off cleanup: removes the Ollama AI-summary feature and the Settings
// dialog (which only existed to toggle it). Deleted after it runs.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function eolOf(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function cutUntil(text, startMarker, stopMarker) {
  const eol = eolOf(text);
  const arr = text.split(eol);
  const s = arr.findIndex((l) => l.includes(startMarker));
  if (s < 0) throw new Error('start not found: ' + startMarker);
  let e = -1;
  for (let i = s + 1; i < arr.length; i++) {
    if (arr[i].includes(stopMarker)) {
      e = i;
      break;
    }
  }
  if (e < 0) throw new Error('stop not found: ' + stopMarker);
  arr.splice(s, e - s);
  return arr.join(eol);
}

function cutThrough(text, startMarker, endMarker) {
  const eol = eolOf(text);
  const arr = text.split(eol);
  const s = arr.findIndex((l) => l.includes(startMarker));
  if (s < 0) throw new Error('start not found: ' + startMarker);
  let e = -1;
  for (let i = s; i < arr.length; i++) {
    if (arr[i].includes(endMarker)) {
      e = i;
      break;
    }
  }
  if (e < 0) throw new Error('end not found: ' + endMarker);
  let end = e;
  if (arr[end + 1] !== undefined && arr[end + 1].trim() === '') end = e + 1;
  arr.splice(s, end - s + 1);
  return arr.join(eol);
}

function dropLines(text, markers) {
  const eol = eolOf(text);
  const arr = text.split(eol).filter((l) => !markers.some((m) => l.includes(m)));
  return arr.join(eol);
}

function edit(rel, fn) {
  const file = path.join(ROOT, rel);
  const before = fs.readFileSync(file, 'utf8');
  const after = fn(before);
  fs.writeFileSync(file, after);
  return { rel, before: before.split(/\r?\n/).length, after: after.split(/\r?\n/).length };
}

const report = [];

/* ------------------------------------------------------------------ main.js */
report.push(
  edit('src/main.js', (t) => {
    t = dropLines(t, ["const Ollama = require('./ollama');", 'const SUMMARY_HISTORY_LIMIT = 10;']);
    t = cutThrough(
      t,
      '// Monitors whose change is being summarized by Ollama',
      'const summarizing = new Set();'
    );
    t = cutThrough(t, '// Ollama summaries are an advanced, opt-in feature', '}');
    t = dropLines(t, ['ollamaEnabled: isOllamaEnabled(),', 'ollamaKey: isOllamaEnabled() && Ollama.keyPresent(),']);
    t = dropLines(t, ['summarizeMonitor(monitor, added);']);
    t = cutUntil(t, "// Asks Ollama's cloud model", '// What was added since the previous version');
    t = cutThrough(t, "ipcMain.handle('ollama:set-enabled'", '  });');
    t = cutThrough(t, "ipcMain.handle('ollama:summarize'", '  });');
    return t;
  })
);

/* --------------------------------------------------------------- preload.js */
report.push(
  edit('src/preload.js', (t) =>
    dropLines(t, [
      "summarize: (id) => ipcRenderer.invoke('ollama:summarize', id),",
      "setOllamaEnabled: (value) => ipcRenderer.invoke('ollama:set-enabled', value),",
    ])
  )
);

/* ------------------------------------------------------- renderer/index.html */
report.push(
  edit('src/renderer/index.html', (t) =>
    dropLines(t, ['<button id="settingsBtn"'])
  )
);

/* ------------------------------------------------------ renderer/app.js */
report.push(
  edit('src/renderer/app.js', (t) => {
    t = dropLines(t, [
      "settingsBtn: document.getElementById('settingsBtn'),",
      "els.settingsBtn.addEventListener('click', openSettings);",
      "state.ollamaEnabled ? 'ollama' : '',",
      "(monitor.summaries && monitor.summaries[0] && monitor.summaries[0].text) || '',",
      'const enabled = !!state.ollamaEnabled;',
      'const note = enabled ? summaryBox(monitor) : null;',
      'if (note) foot.append(summaryButton(monitor, note));',
      'if (note) panel.append(note);',
    ]);
    t = cutUntil(
      t,
      '/* ----------------------------------------------------------------- settings */',
      '/* ------------------------------------------------------------------ history */'
    );
    t = cutUntil(t, '  // The latest Ollama summary for this monitor', '  function draw(force) {');
    return t;
  })
);

/* ------------------------------------------------------------- package.json */
report.push(
  edit('package.json', (t) => {
    const pkg = JSON.parse(t);
    pkg.scripts = Object.fromEntries(
      Object.entries(pkg.scripts).flatMap(([k, v]) => {
        if (k !== 'build') return [[k, v]];
        return [
          [k, v],
          ['dist', 'electron-builder --win portable'],
          ['dist:installer', 'electron-builder --win nsis'],
        ];
      })
    );
    pkg.build = {
      appId: 'com.levelbuxs.driftwatch',
      productName: 'Driftwatch',
      files: ['src/**/*', 'assets/**/*', 'package.json', '!**/.env*', '!test/**', '!dist/**'],
      win: { target: ['portable'] },
    };
    return JSON.stringify(pkg, null, 2) + '\n';
  })
);

for (const r of report) console.log(`${r.rel}: ${r.before} -> ${r.after} lines`);

for (const f of ['src/ollama.js', 'src/env.js', 'test/ollama-test.js', '.env']) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) {
    fs.rmSync(p);
    console.log('deleted ' + f);
  }
}
