// -----------------------------------------------------------------------------
// /data: sanitized on read, unreadable never taken for empty, corrupted
// moved aside, no secret.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, emptyData, loginFingerprint, sanitizeData } from '../src/store.js';

test('sanitize: only valid ids, entries and fingerprints; no prototype', () => {
  const data = sanitizeData({
    devices: {
      '10.0.0.2_10002': { host: '10.0.0.2', port: 10002, model: 'LC\u0000-40' },
      '10.0.0.3_10002': { host: '10.0.0.9', port: 10002 },
      __proto__: { host: '1.1.1.1', port: 1 },
    },
    maxVolume: 500,
    protect: { '10.0.0.2_10002': { power_off: { at: 1, sends: 1 }, other: { at: 1, sends: 1 } } },
    login: {
      salt: 'a'.repeat(32),
      refused: { '10.0.0.2_10002': 'ff', bad: 'ff', '10.0.0.3_10002': 'fff' },
    },
  });
  assert.deepEqual(Object.keys(data.devices), ['10.0.0.2_10002']);
  assert.equal(data.devices['10.0.0.2_10002'].model, 'LC-40');
  assert.equal(data.maxVolume, 100);
  assert.deepEqual(Object.keys(data.protect['10.0.0.2_10002']), ['power_off']);
  assert.deepEqual({ ...data.login.refused }, { '10.0.0.2_10002': 'ff' });
  assert.equal(Object.getPrototypeOf(data.devices), null);
});

test('the login fingerprint: 8 bits, salted', () => {
  const login = { username: 'u', password: 'p' };
  assert.match(loginFingerprint('a'.repeat(32), login), /^[0-9a-f]{2}$/);
  assert.equal(loginFingerprint('a'.repeat(32), undefined), undefined);
  assert.match(emptyData().login.salt, /^[0-9a-f]{32}$/);
});

test('file store: missing gives empty, corrupted moved aside, unreadable throws, mode 0600', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sharp-aquos-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new FileStore({ dir });
  assert.deepEqual(Object.keys((await store.load()).devices), []);
  await store.save({ ...emptyData(), maxVolume: 12 });
  assert.equal((await stat(store.path)).mode & 0o777, 0o600);
  assert.equal((await store.load()).maxVolume, 12);
  await writeFile(store.path, '{nope');
  const reset = await store.load();
  assert.equal(store.corrupted, true);
  assert.equal(reset.maxVolume, undefined);
  assert.match(await readFile(`${store.path}.bad`, 'utf8'), /nope/);
  if (process.getuid?.() !== 0) {
    await store.save(emptyData());
    await chmod(store.path, 0o000);
    await assert.rejects(new FileStore({ dir }).load());
    await chmod(store.path, 0o600);
  }
});

test('sanitize: whether the TV acknowledged a protective command is kept, as a boolean', () => {
  const data = sanitizeData({
    protect: {
      '10.0.0.2_10002': { power_off: { at: 1, sends: 1, acked: true }, mute: { at: 1, sends: 1 } },
      '10.0.0.3_10002': { power_off: { at: 1, sends: 1, acked: 'yes' } },
    },
  });
  assert.equal(data.protect['10.0.0.2_10002'].power_off.acked, true);
  assert.equal(data.protect['10.0.0.2_10002'].mute.acked, false);
  assert.equal(data.protect['10.0.0.3_10002'].power_off.acked, false);
});
