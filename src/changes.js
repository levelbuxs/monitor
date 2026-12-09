// Turns two snapshots into the short text used for alerts and previews.
// Product lists expose additions, removals, and price changes as separate facts.

const DiffText = require('./renderer/diff');

function addedText(previous, current) {
  if (!previous) return String(current || '').trim();
  const ops = DiffText.diffWords(String(previous).slice(0, 6000), String(current).slice(0, 6000));
  return ops
    .filter((op) => op.t === 'ins')
    .map((op) => op.v)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function addedItemsText(previousItems, items) {
  if (!Array.isArray(items) || !items.length) return '';

  const known = new Set((Array.isArray(previousItems) ? previousItems : []).map((item) => item && item.key));
  return items
    .filter((item) => item && !known.has(item.key))
    .map((item) => {
      const title = String(item.title || '').trim();
      const price = String(item.price || '').trim();
      return price ? title + ' — ' + price : title;
    })
    .filter(Boolean)
    .join('\n')
    .slice(0, 2000);
}

function removedItemsText(previousItems, items) {
  if (!Array.isArray(previousItems) || !previousItems.length) return '';
  const currentKeys = new Set((Array.isArray(items) ? items : []).map((item) => item && item.key));
  return previousItems
    .filter((item) => item && item.key && !currentKeys.has(item.key))
    .map((item) => {
      const title = String(item.title || '').trim();
      const price = String(item.price || '').trim();
      return title ? (price ? title + ' — ' + price : title) : '';
    })
    .filter(Boolean)
    .map((line) => 'Removed: ' + line)
    .join('\n')
    .slice(0, 2000);
}

function changedItemsText(previousItems, items) {
  const before = new Map(
    (Array.isArray(previousItems) ? previousItems : []).map((item) => [item && item.key, item])
  );
  const changes = [];

  for (const item of Array.isArray(items) ? items : []) {
    const old = item && before.get(item.key);
    if (!old) continue;

    const price = String(item.price || '').trim();
    const oldPrice = String(old.price || '').trim();
    if (!price || !oldPrice || price === oldPrice) continue;

    changes.push(String(item.title || '').trim() + ' — ' + price + ' (was ' + oldPrice + ')');
  }

  return changes.join('\n').slice(0, 2000);
}

// When parts are labelled, say which part changed instead of reporting one
// anonymous word salad. Falls back to index matching if a label is missing.
function addedPartsText(previousParts, parts) {
  if (!Array.isArray(parts) || parts.length < 2 || !parts.some((part) => part && part.label)) return '';
  const previous = Array.isArray(previousParts) ? previousParts : [];

  const chunks = [];
  parts.forEach((part, index) => {
    if (!part) return;

    const old =
      previous.find((entry) => entry && entry.label === part.label) ||
      (previous.length === parts.length ? previous[index] : null);

    if (!old) {
      if (part.text) chunks.push((part.label ? part.label + ': ' : '') + String(part.text).slice(0, 300));
      return;
    }

    const added = addedText(old.text, part.text);
    if (added) chunks.push((part.label ? part.label + ': ' : '') + added);
  });

  return chunks.join('\n').slice(0, 2000);
}

module.exports = { addedText, addedItemsText, removedItemsText, changedItemsText, addedPartsText };
