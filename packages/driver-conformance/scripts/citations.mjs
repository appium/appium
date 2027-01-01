import assert from 'node:assert/strict';

/** Count numbered steps under an anchor in the digest-verified WD HTML. */
export function countSteps(html, anchor) {
  const start = html.indexOf('id="' + anchor + '"');
  assert(start >= 0, anchor);
  const counts = {};
  const stack = [];
  // This edition uses explicit list tags. Exclude unnumbered conditions and event tables.
  for (const [, end, tag] of html.slice(start).matchAll(/<(\/?)(ol|ul|li)\b[^>]*>/g)) {
    if (!stack.length && (tag !== 'ol' || end)) continue;
    if (tag === 'li') {
      if (!end) stack.at(-1).count++;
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
      if (!stack.length) return counts;
    }
  }
  assert.fail('Missing ordered list for ' + anchor);
}

/** Check primary algorithm citations against the offline inventory. */
export function checkCitation(req, inventory) {
  const counts = inventory[req.algorithm];
  const label = req.id + ' invalid citation: ' + req.steps;
  if (!counts) {
    assert(/^[A-Za-z§]/.test(req.steps), label);
    return;
  }
  for (const range of req.steps.split(', ')) {
    const match = /^(\d+(?:\.\d+)*)(?:–(\d+(?:\.\d+)*))?$/.exec(range);
    assert(match, label);
    const from = match[1].split('.');
    const to = (match[2] ?? match[1]).split('.');
    const first = Number(from.pop());
    const last = Number(to.pop());
    assert.deepEqual(from, to, label);
    assert(first >= 1 && first <= last && last <= counts[from.join('.') || 'root'], label);
  }
}
