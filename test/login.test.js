// -----------------------------------------------------------------------------
// The login of the TV (ID and password set in its IP control setup): sent
// once per connection after its prompt, never in a log, /data or a status;
// a refusal stops the automatic attempts until the credentials change or
// "Check the TVs" is pressed, also after a restart.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, loginFingerprint } from '../src/store.js';
import { createDevice, linkOf, press, settle, setup, waitFor } from './helpers/app.js';

const LOGIN = { username: 'gladys', password: 'S3cret-pass' };
const config = (fake, login = LOGIN) => ({
  addresses: `127.0.0.1:${fake.port}`,
  username: login.username,
  password: login.password,
});

const noSecret = (t, { logs, store, gladys }) => {
  const everything = JSON.stringify([logs, store.data, gladys.fake.connectionStatuses]);
  assert.ok(!everything.includes(LOGIN.password), 'the password leaked');
  assert.ok(!everything.includes('wrong-pass'), 'the wrong password leaked');
};

test('login asked: ID and password sent once, after their prompts; commands work', async (t) => {
  const ctx = await setup(t, { fakeOptions: { login: LOGIN }, connect: false });
  const { gladys, id, fake } = ctx;
  gladys.fake.config = config(fake);
  await gladys.connect();
  const device = await createDevice(gladys, id);
  assert.deepEqual(fake.loginLines, ['gladys', 'S3cret-pass']);
  const ack = await press(gladys, device, 'volume', 12);
  assert.equal(ack.success, true, ack.error);
  noSecret(t, ctx);
});

test('login asked and none configured: said in the status, nothing sent', async (t) => {
  const { gladys, fake, app } = await setup(t, { fakeOptions: { login: LOGIN } });
  await waitFor(
    () => /ask for a login ID/.test(gladys.fake.connectionStatus?.message?.en ?? ''),
    'the status',
  );
  assert.deepEqual(fake.loginLines, []);
  assert.equal(gladys.fake.discoveredDevices.length, 0);
  void app;
});

test('wrong password (asked again): refused, never sent again by itself; new credentials tried at once', async (t) => {
  const ctx = await setup(t, { fakeOptions: { login: LOGIN }, connect: false });
  const { gladys, fake, app, store } = ctx;
  gladys.fake.config = config(fake, { username: 'gladys', password: 'wrong-pass' });
  await gladys.connect();
  await waitFor(() => linkOf(app).refused, 'the refusal');
  await settle(300);
  assert.deepEqual(fake.loginLines, ['gladys', 'wrong-pass'], 'one attempt only');
  await waitFor(() => /refused by/.test(gladys.fake.connectionStatus?.message?.en ?? ''), 'status');
  await waitFor(() => Object.keys(store.data.login?.refused ?? {}).length === 1, 'kept in /data');
  assert.match(Object.values(store.data.login.refused)[0], /^[0-9a-f]{2}$/, '8 bits only');
  // Saved again with the same credentials: still not sent.
  await gladys.fake.configUpdated(config(fake, { username: 'gladys', password: 'wrong-pass' }));
  await settle(200);
  assert.equal(fake.loginLines.length, 2);
  // The right password: tried at once, the refusal forgotten.
  await gladys.fake.configUpdated(config(fake));
  await waitFor(() => linkOf(app).connected, 'connected with the new credentials');
  await waitFor(() => Object.keys(store.data.login.refused).length === 0, 'refusal cleared');
  noSecret(t, ctx);
});

test('wrong password (connection closed): refused at the second close in a row', async (t) => {
  const ctx = await setup(t, {
    fakeOptions: { login: LOGIN, badLogin: 'close' },
    connect: false,
  });
  const { gladys, fake, app } = ctx;
  gladys.fake.config = config(fake, { username: 'gladys', password: 'wrong-pass' });
  await gladys.connect();
  await waitFor(() => linkOf(app).refused, 'the refusal');
  await settle(300);
  assert.equal(fake.loginLines.length, 4, 'two attempts, then none');
  noSecret(t, ctx);
});

test('refused before a restart: not sent after it with the same credentials; "Check" tries once', async (t) => {
  const store = new MemoryStore();
  const first = await setup(t, { fakeOptions: { login: LOGIN }, connect: false, store });
  first.gladys.fake.config = config(first.fake, { username: 'gladys', password: 'wrong-pass' });
  await first.gladys.connect();
  await waitFor(() => linkOf(first.app).refused, 'the refusal');
  await first.app.stop();
  const port = first.fake.port;
  await first.fake.close();
  const second = await setup(t, {
    fakeOptions: { login: LOGIN, port },
    connect: false,
    store,
  });
  second.gladys.fake.config = config(second.fake, { username: 'gladys', password: 'wrong-pass' });
  await second.gladys.connect();
  await settle(300);
  assert.equal(second.fake.loginLines.length, 0, 'not sent after the restart');
  assert.ok(linkOf(second.app).refused);
  const check = await second.app.checkDevices();
  assert.match(check.en, /refused by the TV \(tried again now once\)/);
  await waitFor(() => second.fake.loginLines.length === 2, 'one attempt from the button');
  await settle(300);
  assert.equal(second.fake.loginLines.length, 2);
});

test('a password without a login ID is ignored and said; the ID and password are validated', async (t) => {
  const { gladys, fake, app } = await setup(t, { connect: false });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, password: 'S3cret-pass' };
  await gladys.connect();
  await waitFor(
    () => /password without a login ID/.test(gladys.fake.connectionStatus?.message?.en ?? ''),
    'the status',
  );
  await app.start({ addresses: `127.0.0.1:${fake.port}`, username: 'a\rb' });
  await waitFor(
    () => /login ID is ignored/.test(gladys.fake.connectionStatus?.message?.en ?? ''),
    'the status',
  );
  assert.ok(!JSON.stringify(gladys.fake.connectionStatuses).includes('S3cret-pass'));
});

test('a "Login:" coming late is never a refusal: the login goes on the next connection; Mute and Power off go', async (t) => {
  const ctx = await setup(t, {
    fakeOptions: { login: LOGIN, promptDelayMs: 150 },
    connect: false,
  });
  const { gladys, id, fake, app, store } = ctx;
  gladys.fake.config = config(fake);
  await gladys.connect();
  const device = await createDevice(gladys, id);
  const link = linkOf(app);
  assert.equal(link.refused, false);
  assert.equal(link.slowLogin, true, 'waits longer for the prompt now');
  assert.deepEqual(fake.loginLines.slice(-2), ['gladys', 'S3cret-pass']);
  assert.equal(Object.keys(store.data.login.refused).length, 0);
  assert.doesNotMatch(JSON.stringify(gladys.fake.connectionStatuses), /refused by/);
  let ack = await press(gladys, device, 'mute');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.mute, true);
  ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.power, false);
  noSecret(t, ctx);
});

test('a "Login:" coming late with no ID configured: said in the status, never a refusal', async (t) => {
  const { gladys, fake, app } = await setup(t, {
    fakeOptions: { login: LOGIN, promptDelayMs: 150 },
  });
  await waitFor(
    () => /ask for a login ID/.test(gladys.fake.connectionStatus?.message?.en ?? ''),
    'the status',
  );
  assert.equal(linkOf(app).refused, false);
  assert.ok(!fake.loginLines.includes('gladys'));
});

test('a refused login: a Power off never opens a connection by itself', async (t) => {
  const ctx = await setup(t, {
    fakeOptions: { login: LOGIN },
    connect: false,
    timings: { commandBudget: 700 },
  });
  const { gladys, id, fake, app } = ctx;
  gladys.fake.config = config(fake);
  await gladys.connect();
  const device = await createDevice(gladys, id);
  const link = linkOf(app);
  // The password changed on the TV: the next connection is refused.
  fake.login = { ...LOGIN, password: 'other-pass' };
  link.session.close();
  await waitFor(() => link.refused, 'the refusal');
  const connections = fake.device.connections;
  const lines = fake.loginLines.length;
  let scheduled = 0;
  const schedule = link.schedule.bind(link);
  link.schedule = (ms) => {
    scheduled += 1;
    return schedule(ms);
  };
  const ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  await settle(200);
  assert.equal(scheduled, 0, 'no attempt scheduled');
  assert.equal(fake.device.connections, connections, 'no connection opened');
  assert.equal(fake.loginLines.length, lines);
});

// A fixed salt, and passwords sharing the 8-bit fingerprint of 'wrong-pass'.
const SALT = '0123456789abcdef0123456789abcdef';
const fpOf = (password) => loginFingerprint(SALT, { username: 'gladys', password });
const collisions = (() => {
  const out = [];
  for (let i = 0; out.length < 2; i += 1) {
    if (fpOf(`pass-${i}`) === fpOf('wrong-pass')) out.push(`pass-${i}`);
  }
  return out;
})();

const refusedStore = (port) => {
  const store = new MemoryStore();
  store.data.login = { salt: SALT, refused: { [`127.0.0.1_${port}`]: fpOf('wrong-pass') } };
  return store;
};

test('fingerprint collision after a restart: blocked, the status says to press "Check"; "Check" tries once and clears it', async (t) => {
  const good = { username: 'gladys', password: collisions[0] };
  const fake0 = await setup(t, { fakeOptions: { login: good }, connect: false });
  const port = fake0.fake.port;
  await fake0.app.stop();
  await fake0.fake.close();
  const store = refusedStore(port);
  const { gladys, fake, app } = await setup(t, {
    fakeOptions: { login: good, port },
    connect: false,
    store,
  });
  gladys.fake.config = config(fake, good);
  await gladys.connect();
  await settle(300);
  assert.equal(fake.loginLines.length, 0, 'the collision blocks it');
  assert.ok(linkOf(app).refused);
  await waitFor(
    () =>
      /stays refused after a restart, press "Check the TVs"/.test(
        gladys.fake.connectionStatus?.message?.en ?? '',
      ),
    'the status',
  );
  await app.checkDevices();
  await waitFor(() => linkOf(app).connected, 'connected after "Check"');
  assert.deepEqual(fake.loginLines, ['gladys', good.password]);
  await waitFor(() => Object.keys(store.data.login.refused).length === 0, 'refusal cleared');
});

test('fingerprint collision: credentials changed while running are always tried', async (t) => {
  const good = { username: 'gladys', password: collisions[1] };
  const fake0 = await setup(t, { fakeOptions: { login: good }, connect: false });
  const port = fake0.fake.port;
  await fake0.app.stop();
  await fake0.fake.close();
  const store = refusedStore(port);
  const { gladys, fake, app } = await setup(t, {
    fakeOptions: { login: good, port },
    connect: false,
    store,
  });
  gladys.fake.config = config(fake, { username: 'gladys', password: 'wrong-pass' });
  await gladys.connect();
  await settle(300);
  assert.equal(fake.loginLines.length, 0, 'the refused credentials are not sent');
  assert.ok(linkOf(app).refused);
  // Same fingerprint, other password: tried at once.
  await gladys.fake.configUpdated(config(fake, good));
  await waitFor(() => linkOf(app).connected, 'connected with the new credentials');
  assert.deepEqual(fake.loginLines, ['gladys', good.password]);
});
