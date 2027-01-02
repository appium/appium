import assert from 'node:assert/strict';

/** Count numbered steps under an anchor in the digest-verified WD HTML. */
export function countSteps(html, anchor) {
  const start = html.indexOf('id="' + anchor + '"');
  assert(start >= 0, anchor);
  const counts = {};
  const stack = [];
  // This edition uses explicit list tags. Exclude unnumbered conditions and event tables.
  for (const [, end, tag] of html.slice(start).matchAll(/<(\/?)(ol|ul|li)\b[^>]*>/g)) {
    if (!stack.length && (tag !== 'ol' || end)) {
      continue;
    }
    if (tag === 'li') {
      if (!end) {
        stack.at(-1).count++;
      }
    } else if (!end) {
      stack.push({tag, count: 0});
    } else {
      const list = stack.pop();
      assert.equal(list.tag, tag, anchor);
      if (tag === 'ol' && stack.every((x) => x.tag === 'ol')) {
        const parent = stack.map((x) => x.count).join('.') || 'root';
        // Alternatives with separate lists have no single nested numbering.
        counts[parent] = Object.hasOwn(counts, parent) ? null : list.count;
      }
      if (!stack.length) {
        return counts;
      }
    }
  }
  assert.fail('Missing ordered list for ' + anchor);
}

/** Check primary algorithm citations against the offline inventory. */
export function checkCitation(req, inventory, definitions) {
  const counts = inventory[req.algorithm];
  const label = req.id + ' invalid citation: ' + req.steps;
  if (!counts) {
    assert.equal(req.steps, definitions[req.algorithm], label);
    return;
  }
  for (const range of req.steps.split(', ')) {
    const match = /^(\d+(?:\.\d+)*)(?:–(\d+(?:\.\d+)*))?$/.exec(range);
    assert(match && !/(^|[.–])0/.test(range), label);
    const from = match[1].split('.');
    const to = (match[2] ?? match[1]).split('.');
    const first = Number(from.pop());
    const last = Number(to.pop());
    assert.deepEqual(from, to, label);
    assert(first >= 1 && first <= last && last <= counts[from.join('.') || 'root'], label);
  }
}

/** Rebuild the offline raw key lookup from this edition's three keyboard tables. */
export function keyRows(html) {
  const rows = {};
  for (const name of ['normalized-key-value', 'code', 'key-location']) {
    const start = html.indexOf('<table', html.indexOf('id="dfn-' + name + '"'));
    const table = html.slice(start, html.indexOf('</table>', start));
    for (const row of table.split('<tr>').slice(2)) {
      const cells = Array.from(row.matchAll(/<td>(.*?)<\/td>/gs), (m) => keyCell(m[1]));
      const value = cells.at(-1);
      if (name === 'code') {
        for (const raw of new Set(cells.slice(0, -1).filter(Boolean))) {
          const record = (rows[raw] ??= {});
          (record.codes ??= []).push(value);
        }
      } else {
        const record = (rows[cells[0]] ??= {});
        if (name === 'key-location') {
          record.location = Number(value);
        } else {
          record.key = value;
        }
      }
    }
  }
  return rows;
}

function keyCell(cell) {
  const value = cell
    .replace(/<[^>]*>/g, '')
    .trim()
    .replace(/^"|"$/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
  return /^\\u[\dA-F]{4}$/.test(value) ? String.fromCodePoint(parseInt(value.slice(2), 16)) : value;
}
