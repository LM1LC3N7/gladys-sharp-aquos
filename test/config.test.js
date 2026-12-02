// -----------------------------------------------------------------------------
// The configuration, normalized: addresses, credentials, cap, defaults.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeConfig,
  parseAddress,
  parseCredential,
  parseMaxVolume,
  parsePlatformId,
  platformId,
} from '../src/config.js';

test('addresses: IPv4 with an optional port; never broadcast, multicast or 0.x', () => {
  assert.deepEqual(parseAddress('192.168.1.50'), { host: '192.168.1.50', port: 10002 });
  assert.deepEqual(parseAddress(' tcp://192.168.1.50:10008/x '), {
    host: '192.168.1.50',
    port: 10008,
  });
  for (const bad of [
    '',
    'tv.local',
    '0.0.0.0',
    '255.255.255.255',
    '224.0.0.1',
    '1.2.3.4:0',
    '1.2.3.4:70000',
    '::1',
  ]) {
    assert.equal(parseAddress(bad), undefined, bad);
  }
});

test('platform ids: the address, exact', () => {
  const id = platformId({ host: '10.0.0.2', port: 10002 });
  assert.equal(id, '10.0.0.2_10002');
  assert.deepEqual(parsePlatformId(id), { host: '10.0.0.2', port: 10002 });
  for (const bad of ['10.0.0.2_10002_z1', '10.0.0.2', '010.0.0.2_10002', '10.0.0.2_010002', 'x']) {
    assert.equal(parsePlatformId(bad), undefined, bad);
  }
});

test('credentials: printable ASCII, 32 bytes at most; CR, LF and controls refused', () => {
  assert.equal(parseCredential(' admin '), 'admin');
  assert.equal(parseCredential(undefined), '');
  for (const bad of ['a\rb', 'a\nb', 'a\u0000', 'é', 'x'.repeat(33), 12]) {
    assert.equal(parseCredential(bad), undefined, JSON.stringify(bad));
  }
});

test('normalizeConfig: invalid entries counted (never kept), duplicates dropped, login checked', () => {
  const c = normalizeConfig({
    addresses: '192.168.1.50, nope, 192.168.1.50:10002;192.168.1.51',
    username: 'admin',
    password: 'pw',
    max_volume: '30.9',
  });
  assert.deepEqual(
    c.addresses.map((a) => a.host),
    ['192.168.1.50', '192.168.1.51'],
  );
  assert.equal(c.invalid, 1);
  assert.equal(c.maxVolume, 30, 'rounded down');
  assert.deepEqual(c.login, { username: 'admin', password: 'pw' });
  assert.equal(normalizeConfig({ password: 'pw' }).loginError, 'password_without_username');
  assert.equal(normalizeConfig({ password: 'pw' }).login, undefined);
  assert.equal(normalizeConfig({ username: 'a\nb' }).loginError, 'username');
  assert.equal(normalizeConfig({ username: 'a', password: 'p\rq' }).loginError, 'password');
  assert.equal(normalizeConfig({}).login, undefined);
  assert.equal(normalizeConfig(null).maxVolume, 20);
});

test('the cap: 1..100, unreadable gives the default', () => {
  assert.equal(parseMaxVolume(0), 1);
  assert.equal(parseMaxVolume(500), 100);
  for (const bad of [null, undefined, '', true, 'abc', NaN]) {
    assert.equal(parseMaxVolume(bad), 20, String(bad));
  }
});
