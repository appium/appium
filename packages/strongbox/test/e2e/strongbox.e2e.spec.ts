import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {it} from 'node:test';

import {strongbox} from '../../lib/index.js';

it('lists and lazily reads items persisted by another Strongbox instance', async function (t) {
  const name = `e2e-persistence-${randomUUID()}`;
  const writer = strongbox(name);
  t.after(() => rm(writer.container, {recursive: true, force: true}));

  const first = await writer.createItemWithValue<string>('first', 'original');
  await first.write('updated');
  await writer.createItemWithValue('second item', 'another value');

  const reader = strongbox(name);
  const items = await reader.listItems();
  assert.deepStrictEqual(items.map((item) => item.name).sort(), ['first', 'second-item']);

  const byName = new Map(items.map((item) => [item.name, item]));
  for (const [itemName, expected] of [
    ['first', 'updated'],
    ['second-item', 'another value'],
  ]) {
    const item = byName.get(itemName);
    assert.ok(item);
    assert.strictEqual(item.value, undefined);
    assert.strictEqual(await item.read(), expected);
  }

  await first.clear();
  assert.strictEqual(first.value, undefined);
  assert.strictEqual(await first.read(), undefined);
  assert.deepStrictEqual(
    (await reader.listItems()).map((item) => item.name),
    ['second-item'],
  );
});
