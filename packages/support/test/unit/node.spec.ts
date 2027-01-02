import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it} from 'node:test';

import {node} from '../../lib/index.js';

describe('node utilities', function () {
  describe('getObjectSize', function () {
    it('should be able to calculate size of different object types', function () {
      assert.strictEqual(node.getObjectSize(1), 8);
      assert.strictEqual(node.getObjectSize(true), 4);
      assert.strictEqual(node.getObjectSize('yolo'), 8);
      assert.strictEqual(node.getObjectSize(null), 0);
      assert.strictEqual(node.getObjectSize({}), 0);
      assert.strictEqual(node.getObjectSize(Buffer.from([1, 2, 3])), 3);
      assert.strictEqual(
        node.getObjectSize({
          a: 1,
          b: 2,
          c: {
            d: 4,
          },
        }),
        32,
      );
    });

    it('should size symbols by their descriptions', function () {
      assert.strictEqual(node.getObjectSize(Symbol()), 0);
      assert.strictEqual(node.getObjectSize(Symbol.for('ab')), 4);
      assert.strictEqual(node.getObjectSize({[Symbol('x')]: 1}), 10);
    });

    it('should count shared objects once across properties and array elements', function () {
      const entry = {x: 1};
      assert.strictEqual(node.getObjectSize({a: entry, b: [entry]}), 14);
      assert.strictEqual(node.getObjectSize({b: [entry], a: entry}), 14);
      assert.strictEqual(node.getObjectSize([entry, entry]), 10);
      assert.strictEqual(node.getObjectSize([entry, {x: 1}]), 20);
    });

    it('should count every property name regardless of reference order', function () {
      const entry = {x: 1};
      assert.strictEqual(node.getObjectSize({a: entry, long: entry}), 20);
      assert.strictEqual(node.getObjectSize({long: entry, a: entry}), 20);
    });

    it('should count buffers by identity across properties and array elements', function () {
      const buf = Buffer.alloc(3);
      assert.strictEqual(node.getObjectSize({a: buf, b: buf}), 7);
      assert.strictEqual(node.getObjectSize([buf, buf]), 3);
      assert.strictEqual(node.getObjectSize({a: buf, b: [buf]}), 7);
      assert.strictEqual(node.getObjectSize([buf, Buffer.from(buf)]), 6);
    });

    it('should count a self-referencing object once', function () {
      const obj: {x: number; self?: unknown} = {x: 1};
      obj.self = obj;
      assert.strictEqual(node.getObjectSize(obj), 18);
    });

    it('should size arrays even when an own property shadows reduce', function () {
      const items = Object.assign([1, 2], {reduce: 0});
      assert.strictEqual(node.getObjectSize(items), 16);
      assert.strictEqual(node.getObjectSize({a: items}), 18);
    });

    it('should size indexed elements independently of a custom array iterator', function () {
      const items = Object.assign([1, 2], {[Symbol.iterator]: () => [0].values()});
      assert.strictEqual(node.getObjectSize(items), 16);
    });

    it('should skip holes when reading sparse arrays', function () {
      const sparse = [1];
      sparse[2] = 2;
      const items = new Proxy(sparse, {
        get(target, key, receiver) {
          assert.notStrictEqual(key, '1');
          return Reflect.get(target, key, receiver);
        },
      });
      assert.strictEqual(node.getObjectSize(items), 16);
    });

    it('should size arrays with circular references', function () {
      const self: unknown[] = [1];
      self.push(self);
      assert.strictEqual(node.getObjectSize(self), 8);

      const first: unknown[] = [1];
      const second: unknown[] = [2, first];
      first.push(second);
      assert.strictEqual(node.getObjectSize(first), 16);
      assert.strictEqual(node.getObjectSize({items: [1, 2]}), 26);
    });
  });

  describe('getModuleRootSync', function () {
    it("should be able to find current module's root", function () {
      assert.ok(
        path.resolve(import.meta.dirname).includes(node.getModuleRootSync('@appium/support', import.meta.filename)!),
      );
    });

    it('should return null if no root is found', function () {
      assert.strictEqual(node.getModuleRootSync('yolo', import.meta.filename), null);
    });
  });

  describe('getObjectId', function () {
    it('should be able to calculate object identifiers', function () {
      const obj1 = {};
      const obj2 = {};
      assert.notStrictEqual(node.getObjectId({}), node.getObjectId(obj1));
      assert.notStrictEqual(node.getObjectId({}), node.getObjectId(obj2));
      assert.notStrictEqual(node.getObjectId(obj1), node.getObjectId(obj2));
      assert.strictEqual(node.getObjectId(obj1), node.getObjectId(obj1));
      assert.strictEqual(node.getObjectId(obj2), node.getObjectId(obj2));
    });
  });

  describe('deepFreeze', function () {
    it('should be able to deep freeze objects', function () {
      const obj1 = {};
      assert.deepStrictEqual(node.deepFreeze(obj1), obj1);
      const obj2 = node.deepFreeze({a: {b: 'c'}});
      assert.throws(() => ((obj2 as any).a.b = 'd'));
      assert.strictEqual(node.deepFreeze(1), 1);
      assert.strictEqual(node.deepFreeze(null), null);
      const obj3 = [1, {}, 3];
      assert.strictEqual(node.deepFreeze(obj3), obj3);
    });

    it('should be able to deep freeze objects with circular references', function () {
      const obj: Record<string, unknown> = {a: {b: 'c'}};
      obj.self = obj;
      (obj.a as Record<string, unknown>).parent = obj;
      assert.strictEqual(node.deepFreeze(obj), obj);
      assert.ok(Object.isFrozen(obj));
      assert.ok(Object.isFrozen(obj.a));
      assert.throws(() => ((obj.a as any).b = 'd'));
    });

    it('should be able to deep freeze objects with shared references', function () {
      const shared = {b: 'c'};
      const obj = {first: shared, second: shared};
      assert.strictEqual(node.deepFreeze(obj), obj);
      assert.ok(Object.isFrozen(shared));
    });

    it('should not freeze objects nested under symbol keys', function () {
      const sym = Symbol('state');
      const obj = {[sym]: {n: 0}};
      assert.strictEqual(node.deepFreeze(obj), obj);
      assert.ok(Object.isFrozen(obj));
      assert.ok(!Object.isFrozen(obj[sym]));
      // A Buffer under a symbol key must not make deepFreeze throw
      const bufSym = Symbol('data');
      assert.doesNotThrow(() => node.deepFreeze({[bufSym]: Buffer.from('a')}));
    });

    it('should freeze a top-level function and its own properties', function () {
      const fn: any = Object.assign(() => {}, {opts: {a: 1}});
      assert.strictEqual(node.deepFreeze(fn), fn);
      assert.ok(Object.isFrozen(fn));
      assert.ok(Object.isFrozen(fn.opts));
    });
  });
});
