import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {IpcData, IpcMessage} from '@appium/types';

import {AppiumIpc, EVT_MESSAGE, EVT_UNSUBSCRIBED} from '../../../lib/basedriver/ipc.js';

/** Lets pending callbacks run, without waiting for real time. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('AppiumIpc', function () {
  describe('subscriptionExists', function () {
    it('should return false when no topic exists', function () {
      const ipc = new AppiumIpc();
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), false);
    });
    it('should return false when topic exists but no subscriber', function () {
      const ipc = new AppiumIpc();
      ipc.subscribe('foo', 'bar');
      assert.strictEqual(ipc.subscriptionExists('foo', 'baz'), false);
    });
    it('should return true when subscriber is subscribed', function () {
      const ipc = new AppiumIpc();
      ipc.subscribe('foo', 'bar');
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), true);
    });
  });

  describe('subscribe', function () {
    it('should throw if subscription already exists', function () {
      const ipc = new AppiumIpc();
      ipc.subscribe('foo', 'bar');
      assert.throws(() => ipc.subscribe('foo', 'bar'));
    });

    it('should throw when subscribing to a new topic beyond the limit', function () {
      const ipc = new AppiumIpc({maxTopics: 2});
      ipc.subscribe('topic1', 'sub1');
      ipc.subscribe('topic2', 'sub2');
      assert.throws(() => ipc.subscribe('topic3', 'sub3'), /2/);
    });

    it('should allow multiple subscribers on the same topic without counting extra topics', function () {
      const ipc = new AppiumIpc({maxTopics: 2});
      ipc.subscribe('topic1', 'sub1');
      ipc.subscribe('topic1', 'sub2');
      ipc.subscribe('topic2', 'sub3');
      assert.throws(() => ipc.subscribe('topic3', 'sub4'), /2/);
    });

    it('should mention --max-ipc-topics in the error when the topic limit is reached', function () {
      const ipc = new AppiumIpc({maxTopics: 1});
      ipc.subscribe('topic1', 'sub1');
      assert.throws(
        () => ipc.subscribe('topic2', 'sub2'),
        /Cannot create new IPC topic 'topic2': maximum of 1 topics per session reached\. Adjust with the --max-ipc-topics server arg\./,
      );
    });
  });

  describe('unsubscribe', function () {
    for (const viaSubscription of [false, true]) {
      for (const afterMessage of [false, true]) {
        it(
          `should finish waiters despite a throwing observer with viaSubscription=${viaSubscription}, afterMessage=${afterMessage}`,
          {timeout: 2000},
          async function () {
            const ipc = new AppiumIpc();
            const sub = ipc.subscribe('foo', 'bar');
            const error = new Error('unsubscribe observer failed');
            sub.on(EVT_UNSUBSCRIBED, () => {
              throw error;
            });
            const iterators = [sub[Symbol.asyncIterator](), sub[Symbol.asyncIterator]()];
            let pending = iterators.map((iterator) => iterator.next());
            if (afterMessage) {
              await ipc.publish('foo', 'baz', 'message');
              for (const result of await Promise.all(pending)) {
                assert.equal(result.value?.data, 'message');
              }
              pending = iterators.map((iterator) => iterator.next());
            }

            assert.throws(() => (viaSubscription ? sub.unsubscribe() : ipc.unsubscribe('foo', 'bar')), error);

            assert.equal(sub.isActive, false);
            assert.equal(sub.listenerCount(EVT_MESSAGE), 0);
            assert.equal(sub.unsubscribe(), false);
            assert.equal(ipc.unsubscribe('foo', 'bar'), false);
            assert.deepEqual(await Promise.all(pending), [
              {done: true, value: undefined},
              {done: true, value: undefined},
            ]);
          },
        );
      }

      it(
        `should finish all waiting iterators and notify once with viaSubscription=${viaSubscription}`,
        {timeout: 2000},
        async function () {
          const ipc = new AppiumIpc();
          const sub = ipc.subscribe('foo', 'bar');
          let notifications = 0;
          sub.on(EVT_UNSUBSCRIBED, () => notifications++);
          const first = sub[Symbol.asyncIterator]().next();
          const second = sub[Symbol.asyncIterator]().next();

          assert.equal(viaSubscription ? sub.unsubscribe() : ipc.unsubscribe('foo', 'bar'), true);
          assert.equal(sub.isActive, false);
          assert.equal(sub.unsubscribe(), false);
          assert.equal(ipc.unsubscribe('foo', 'bar'), false);
          assert.equal(notifications, 1);
          assert.deepEqual(await Promise.all([first, second]), [
            {done: true, value: undefined},
            {done: true, value: undefined},
          ]);
          assert.equal(sub.listenerCount(EVT_MESSAGE), 0);
        },
      );
    }

    it('should preserve caller unsubscribe listeners after an iterator receives a message', async function () {
      const ipc = new AppiumIpc();
      const sub = ipc.subscribe('foo', 'bar');
      let notifications = 0;
      sub.on(EVT_UNSUBSCRIBED, () => notifications++);
      const iterator = sub[Symbol.asyncIterator]();
      const next = iterator.next();
      await ipc.publish('foo', 'baz', 'message');
      assert.equal((await next).value?.data, 'message');
      await iterator.return(undefined);

      sub.unsubscribe();

      assert.equal(notifications, 1);
      assert.equal(sub.listenerCount(EVT_MESSAGE), 0);
    });

    it('should remove from list of subscriptions', function () {
      const ipc = new AppiumIpc();
      ipc.subscribe('foo', 'bar');
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), true);
      ipc.unsubscribe('foo', 'bar');
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), false);
    });

    it('should unsubscribe via subscription object', function () {
      const ipc = new AppiumIpc();
      const sub = ipc.subscribe('foo', 'bar');
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), true);
      sub.unsubscribe();
      assert.strictEqual(ipc.subscriptionExists('foo', 'bar'), false);
    });
  });

  describe('publish', function () {
    it('should publish a circular array as an isolated copy', async function () {
      const ipc = new AppiumIpc();
      const payload: IpcData[] = [1];
      payload.push(payload);
      let received: IpcData[] | undefined;
      ipc.subscribe<IpcData[]>('foo', 'bar').on(EVT_MESSAGE, ({data}) => {
        received = data;
      });

      await ipc.publish('foo', 'baz', payload);

      assert.ok(received);
      assert.notStrictEqual(received, payload);
      assert.strictEqual(received[0], 1);
      assert.strictEqual(received[1], received);
    });

    it('should publish messages to all subscribers', async function () {
      const ipc = new AppiumIpc();
      const payload = {some: {cool: 'obj'}};
      let sub1Res: IpcMessage<typeof payload>;
      let sub2Res: IpcMessage<typeof payload>;
      const sub1 = ipc.subscribe('foo', 'bar');
      const sub2 = ipc.subscribe('foo', 'baz');
      sub1.on(EVT_MESSAGE, (message) => (sub1Res = message as IpcMessage<typeof payload>));
      sub2.on(EVT_MESSAGE, (message) => (sub2Res = message as IpcMessage<typeof payload>));
      await ipc.publish('foo', 'zowee', payload);

      assert.deepStrictEqual(sub1Res!.data, payload);
      assert.deepStrictEqual(sub2Res!.data, payload);

      assert.strictEqual(sub1Res!.publisher, 'zowee');
      assert.strictEqual(sub2Res!.publisher, 'zowee');

      assert.strictEqual(sub1Res!.topic, 'foo');
      assert.strictEqual(sub2Res!.topic, 'foo');

      assert.ok(Object.hasOwn(sub1Res!, 'timestampMs'));
      assert.ok(Object.hasOwn(sub2Res!, 'timestampMs'));
    });

    it('should not publish messages to the publisher', async function () {
      const ipc = new AppiumIpc();
      const payload = {some: {cool: 'obj'}};
      let sub1Res: IpcMessage<typeof payload>;
      let sub2Res: IpcMessage<typeof payload>;
      const sub1 = ipc.subscribe('foo', 'bar');
      const sub2 = ipc.subscribe('foo', 'baz');
      sub1.on(EVT_MESSAGE, (message) => (sub1Res = message as IpcMessage<typeof payload>));
      sub2.on(EVT_MESSAGE, (message) => (sub2Res = message as IpcMessage<typeof payload>));
      await ipc.publish('foo', 'baz', payload);

      assert.ok(!sub2Res!);
      assert.deepStrictEqual(sub1Res!.data, payload);
      assert.strictEqual(sub1Res!.publisher, 'baz');
    });

    it('should publish using subscription object', async function () {
      const ipc = new AppiumIpc();
      const payload = {some: {cool: 'obj'}};
      let sub1Res: IpcMessage<typeof payload>;
      const sub1 = ipc.subscribe('foo', 'bar');
      const sub2 = ipc.subscribe('foo', 'baz');
      sub1.on(EVT_MESSAGE, (message) => (sub1Res = message as IpcMessage<typeof payload>));
      await sub2.publish(payload);

      assert.deepStrictEqual(sub1Res!.data, payload);
      assert.strictEqual(sub1Res!.publisher, 'baz');
      assert.strictEqual(sub1Res!.topic, 'foo');
      assert.ok(Object.hasOwn(sub1Res!, 'timestampMs'));
    });

    it('should not publish to unsubscribed subscribers', async function () {
      const ipc = new AppiumIpc();
      const sub1 = ipc.subscribe<boolean>('foo', 'bar');
      let sub1Res: boolean = false;
      sub1.on(EVT_MESSAGE, (message) => (sub1Res = message.data));
      sub1.unsubscribe();
      await ipc.publish<boolean>('foo', 'baz', true);
      assert.strictEqual(sub1Res, false);
    });

    it('should not allow publish from subscription object after unsubscribing', async function () {
      const ipc = new AppiumIpc();
      const sub1 = ipc.subscribe<boolean>('foo', 'bar');
      sub1.unsubscribe();
      await assert.rejects(sub1.publish(true), /Cannot publish data to topic from subscription after unsubscribing/);
    });

    it('should be no race conditions with publishing and unsubscribing', async function () {
      const ipc = new AppiumIpc();
      const payload = {some: {cool: 'obj'}};
      let rcvdCount = 0;
      const sub1 = ipc.subscribe<typeof payload>('foo', 'bar');
      sub1.on(EVT_MESSAGE, () => {
        rcvdCount++;
      });
      const promises = [];
      promises.push(ipc.publish('foo', 'baz', payload)); // intentionally call without awaiting
      sub1.unsubscribe(); // intentionally call without awaiting
      promises.push(ipc.publish('foo', 'baz', payload)); // intentionally call without awaiting
      // now that we've fired off a couple publishes, let's unsubscribe
      await nextTurn();
      assert.strictEqual(rcvdCount, 1); // not 0 or 2
      await Promise.all(promises);
    });

    it('should allow running ipc commands in publish event callback', async function () {
      const ipc = new AppiumIpc();
      const payload = {some: {cool: 'obj'}};
      let sub1Res: IpcMessage<typeof payload>;
      let sub1Res2: IpcMessage<typeof payload> | undefined;
      const sub1 = ipc.subscribe('foo', 'bar');
      sub1.on(EVT_MESSAGE, async (message) => {
        sub1Res = message as IpcMessage<typeof payload>;
        sub1Res2 = ipc.getMessage<typeof payload>('foo');
      });
      await ipc.publish('foo', 'baz', payload);
      await nextTurn();
      assert.deepStrictEqual(sub1Res!.data, payload);
      assert.strictEqual(sub1Res!.publisher, 'baz');
      assert.deepStrictEqual(sub1Res2!.data, payload);
      assert.strictEqual(sub1Res2!.publisher, 'baz');
    });

    it('should throw an error when trying to publish a large message', async function () {
      const ipc = new AppiumIpc({maxObjSize: 20}); // very small message size
      const payload1 = 'hi'; // not so many bytes
      const payload2 = 'helloworld!'.repeat(100); // lotsa bytes
      assert.strictEqual(await ipc.publish('foo', 'bar', payload1), undefined);
      await assert.rejects(ipc.publish('foo', 'bar', payload2), /20/);
    });

    it('should throw an error when publishing to a new topic beyond the limit', async function () {
      const ipc = new AppiumIpc({maxTopics: 2});
      await ipc.publish('topic1', 'pub', true);
      await ipc.publish('topic2', 'pub', true);
      await assert.rejects(ipc.publish('topic3', 'pub', true), /2/);
    });

    it('should count publish-only topics toward the limit without a prior subscribe', async function () {
      const ipc = new AppiumIpc({maxTopics: 2});
      await ipc.publish('topic1', 'pub', true);
      ipc.subscribe('topic2', 'sub');
      await assert.rejects(ipc.publish('topic3', 'pub', true), /--max-ipc-topics/);
    });

    it('should not allow sharing actual published object, only copies', async function () {
      const ipc = new AppiumIpc();
      const payload = {foo: 'bar'};
      type MsgType = typeof payload;
      const sub1 = ipc.subscribe<MsgType>('foo', 'sub1');
      const sub2 = ipc.subscribe<MsgType>('foo', 'sub2');
      sub1.on('message', ({data}) => {
        assert.deepStrictEqual(data, {foo: 'bar'});
        data.foo = 'bad';
      });
      sub2.on('message', ({data}) => {
        assert.deepStrictEqual(data, {foo: 'bar'});
        data.foo = 'bad2';
      });
      await ipc.publish<MsgType>('foo', 'pub1', payload);
      await nextTurn();

      // allowing subscribers to change the data they received should not change the original obj
      assert.deepStrictEqual(payload, {foo: 'bar'});

      // changing original object should not change what was published
      payload.foo = 'new';
      assert.deepStrictEqual(sub1.getMessage()!.data, {foo: 'bar'});
    });
  });

  describe('getMessage', function () {
    it('should get the message previously published, even if previously retrieved', async function () {
      const ipc = new AppiumIpc();
      const payload1 = {hello: 'world'};
      const payload2 = 3;
      await ipc.publish('foo', 'bar', payload1);
      await ipc.publish('foo', 'baz', payload2);
      await ipc.publish('other', 'bar', 5); // should not get message published on other topic
      assert.strictEqual(ipc.getMessage('foo')!.data, payload2);
    });

    it('should get the message from the subscription object', async function () {
      const ipc = new AppiumIpc();
      const payload1 = {hello: 'world'};
      type PayloadType = typeof payload1;
      const sub1 = ipc.subscribe<PayloadType>('foo', 'bar');
      const sub2 = ipc.subscribe<PayloadType>('foo', 'baz');
      await sub1.publish(payload1);
      assert.deepStrictEqual(sub2.getMessage()!.data, payload1);
    });

    it('should be no race conditions with publishing', async function () {
      const ipc = new AppiumIpc();
      const p = ipc.publish('foo', 'bar', true); // intentionally avoid waiting
      const msg = ipc.getMessage('foo');
      assert.strictEqual(msg!.data, true);
      await p; // just make sure promise is done
    });

    it('should not allow getting message from subscription object after unsubscribing', function () {
      const ipc = new AppiumIpc();
      const sub1 = ipc.subscribe<boolean>('foo', 'bar');
      sub1.unsubscribe();
      assert.throws(() => sub1.getMessage());
    });

    it('should get messages from the async iterator of the subscription object', async function () {
      const ipc = new AppiumIpc();
      const payload1 = {hello: 'world'};
      const payload2 = {hello: 'goodbye'};
      const payload3 = {hello: 'everyone'};
      type PayloadType = {hello: string};
      const received: PayloadType[] = [];
      const sub1 = ipc.subscribe<PayloadType>('foo', 'bar');
      const sub2 = ipc.subscribe<PayloadType>('foo', 'baz');

      const sendLoop = async () => {
        await nextTurn();
        await sub1.publish(payload1);
        await sub1.publish(payload2);
        await sub1.publish(payload3);
      };

      const rcvLoop = async () => {
        let i = 0;
        for await (const message of sub2) {
          i++;
          assert.strictEqual(message.publisher, 'bar');
          assert.strictEqual(message.topic, 'foo');
          received.push(message.data);
          if (i >= 3) {
            break;
          }
        }
      };

      await Promise.all([rcvLoop(), sendLoop()]);
      assert.deepStrictEqual(received, [payload1, payload2, payload3]);
    });

    it('should stop async iterator after unsubscribe', async function () {
      const ipc = new AppiumIpc();
      const payload1 = {hello: 'world'};
      const payload2 = {hello: 'goodbye'};
      const payload3 = {hello: 'everyone'};
      type PayloadType = {hello: string};
      const received: PayloadType[] = [];
      const sub1 = ipc.subscribe<PayloadType>('foo', 'bar');
      const sub2 = ipc.subscribe<PayloadType>('foo', 'baz');

      const sendLoop = async () => {
        await nextTurn();
        await sub1.publish(payload1);
        await nextTurn();
        sub2.unsubscribe(); // unsubscribe the receiver here but keep publishing
        await sub1.publish(payload2);
        await sub1.publish(payload3);
      };

      const rcvLoop = async () => {
        for await (const message of sub2) {
          assert.strictEqual(message.publisher, 'bar');
          assert.strictEqual(message.topic, 'foo');
          received.push(message.data);
        }
      };

      await Promise.all([rcvLoop(), sendLoop()]);
      assert.deepStrictEqual(received, [payload1]); // should only have one payload since we unsubscribed
    });
  });

  describe('isActive', function () {
    it('should tell the truth about subscription status', function () {
      const ipc = new AppiumIpc();
      const sub1 = ipc.subscribe<boolean>('foo', 'bar');
      assert.strictEqual(sub1.isActive, true);
      sub1.unsubscribe();
      assert.strictEqual(sub1.isActive, false);
    });
  });
});
