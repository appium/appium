import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {connectHost, isLocalServerHost} from '../../lib/host.js';

describe('host', function () {
  describe('isLocalServerHost', function () {
    for (const host of [
      'localhost',
      'LOCALHOST',
      '127.0.0.1',
      '127.0.0.2',
      '127.1',
      '0x7f.1',
      '2130706433',
      '::1',
      '::',
      '0.0.0.0',
      '::ffff:127.0.0.1',
      '::ffff:7f00:2',
    ]) {
      it(`should treat ${host} as local`, function () {
        assert.equal(isLocalServerHost(host), true);
      });
    }

    for (const host of ['192.168.1.5', '128.0.0.1', '::ffff:c0a8:105', 'example.com', 'not a host']) {
      it(`should not treat ${host} as local`, function () {
        assert.equal(isLocalServerHost(host), false);
      });
    }
  });

  describe('connectHost', function () {
    const bound = (address: string) => ({address: () => ({address, family: 'IPv6', port: 4723})});

    it('should use the bound address for localhost', function () {
      assert.equal(connectHost('localhost', bound('::1')), '::1');
    });

    it('should keep localhost if the bound address is unknown', function () {
      assert.equal(connectHost('localhost', {address: () => null}), 'localhost');
      assert.equal(connectHost('localhost'), 'localhost');
    });

    it('should keep a literal address', function () {
      assert.equal(connectHost('127.0.0.1', bound('::1')), '127.0.0.1');
    });
  });
});
