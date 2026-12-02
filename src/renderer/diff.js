// Word-level diff: returns a list of { t: 'same' | 'ins' | 'del', v: string }
// ops that render the change from `before` to `after`.
(function (root) {
  function tokenize(text) {
    return String(text == null ? '' : text).match(/\s+|[^\s]+/g) || [];
  }

  function lcsOps(a, b) {
    const n = a.length;
    const m = b.length;
    const table = new Array(n + 1);
    for (let i = 0; i <= n; i++) table[i] = new Int32Array(m + 1);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }

    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ t: 'same', v: a[i] });
        i++;
        j++;
      } else if (table[i + 1][j] >= table[i][j + 1]) {
        ops.push({ t: 'del', v: a[i] });
        i++;
      } else {
        ops.push({ t: 'ins', v: b[j] });
        j++;
      }
    }
    while (i < n) ops.push({ t: 'del', v: a[i++] });
    while (j < m) ops.push({ t: 'ins', v: b[j++] });
    return ops;
  }

  function merge(ops) {
    const out = [];
    for (const op of ops) {
      const last = out[out.length - 1];
      if (last && last.t === op.t) last.v += op.v;
      else out.push({ t: op.t, v: op.v });
    }
    return out;
  }

  function diffWords(before, after) {
    const a = tokenize(before);
    const b = tokenize(after);

    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }

    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);

    let middle;
    if (midA.length * midB.length <= 250000) {
      middle = lcsOps(midA, midB);
    } else {
      middle = [];
      if (midA.length) middle.push({ t: 'del', v: midA.join('') });
      if (midB.length) middle.push({ t: 'ins', v: midB.join('') });
    }

    const ops = [];
    if (start > 0) ops.push({ t: 'same', v: a.slice(0, start).join('') });
    ops.push(...middle);
    if (endA < a.length) ops.push({ t: 'same', v: a.slice(endA).join('') });
    return merge(ops);
  }

  function stats(ops) {
    let added = 0;
    let removed = 0;
    for (const op of ops) {
      if (op.t === 'ins') added += op.v.length;
      else if (op.t === 'del') removed += op.v.length;
    }
    return { added, removed };
  }

  const api = { tokenize, diffWords, stats };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DiffText = api;
})(typeof window !== 'undefined' ? window : globalThis);
