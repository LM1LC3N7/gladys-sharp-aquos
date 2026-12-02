// -----------------------------------------------------------------------------
// Power off and Mute: never blocked (queue, cap, configuration, a stalled
// request, a full queue, a restart), nothing queued before them goes after
// them, kept and sent again while not confirmed, never fighting a TV turned
// on again later.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SharpAquosApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { buildDevice } from '../src/model.js';
import { MemoryStore, emptyData } from '../src/store.js';
import {
  FAST,
  SELECTOR,
  createDevice,
  linkOf,
  memoryLogger,
  press,
  settle,
  setup,
  timers,
  waitFor,
} from './helpers/app.js';
import { startFakeSharp } from './fixtures/fakeSharp.js';

const writes = (fake) => fake.commands.filter((c) => !c.endsWith('????'));

test('power off while a command is stalled: sent next; the commands waiting are cancelled', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await createDevice(gladys, id);
  fake.override.set('VOLM12  ', 'silent');
  const stuck = press(gladys, device, 'volume', 12);
  await waitFor(() => fake.commands.includes('VOLM12  '), 'the stalled command on the wire');
  const order = [];
  stuck.then(() => order.push('stuck'));
  const waiting = press(gladys, device, 'volume', 13);
  waiting.then(() => order.push('waiting'));
  const source = press(gladys, device, 'source', '2');
  const off = await press(gladys, device, 'power_off');
  assert.equal(off.success, true, off.error);
  assert.equal(fake.tv.power, false);
  const acks = await Promise.all([stuck, waiting, source]);
  assert.equal(acks[0].success, false);
  assert.match(acks[1].error, /power off or a mute: nothing sent/);
  assert.match(acks[2].error, /power off or a mute: nothing sent/);
  assert.equal(order[0], 'waiting', 'cancelled at once by the power off');
  await settle(100);
  assert.equal(fake.writes('VOLM13').length, 0);
  assert.equal(fake.writes('IAVD').length, 0);
  assert.equal(writes(fake).at(-1), 'POWR0   ', 'nothing written after the power off');
});

test('power off and mute never depend on the cap nor on a readable configuration', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { connect: false });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 1 };
  await gladys.connect();
  const device = await createDevice(gladys, id);
  gladys.getConfig = async () => {
    throw new Error('503');
  };
  await app.connected();
  let ack = await press(gladys, device, 'mute');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.mute, true);
  assert.deepEqual(fake.writes('MUTE'), ['MUTE1   '], 'never the toggle');
  ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.power, false);
  // Mute on a TV in standby: ERR, then read in standby: nothing plays, done.
  ack = await press(gladys, device, 'mute');
  assert.equal(ack.success, true, ack.error);
});

test('getConfig() failing in connected: retried spaced, the status says it, then it recovers', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  await createDevice(gladys, id);
  const real = gladys.getConfig.bind(gladys);
  let failures = 1;
  let calls = 0;
  gladys.getConfig = async () => {
    calls += 1;
    if (failures > 0) {
      failures -= 1;
      throw new Error('502');
    }
    return real();
  };
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 30 };
  await app.connected();
  assert.match(gladys.fake.connectionStatus.message.en, /could not be read/);
  await waitFor(() => app.maxVolume === 30, 'the configuration read again');
  assert.equal(calls, 2);
  await waitFor(() => !gladys.fake.connectionStatus.message, 'the status cleared');
});

test('power off with the TV away: kept, then sent first when the connection comes back', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { timings: { commandBudget: 900 } });
  const device = await createDevice(gladys, id);
  const port = fake.port;
  await fake.close();
  await waitFor(() => !linkOf(app).ready, 'the link down');
  const ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  assert.match(ack.error, /kept, sent when the connection comes back/);
  assert.ok(app.data.protect[`127.0.0.1_${port}`]?.power_off, 'kept in /data');
  // The TV comes back on the same port: the power off goes first.
  const back = await startFakeSharp({ port });
  t.after(() => back.close());
  await waitFor(() => back.tv.power === false, 'sent at the reconnection', 5_000);
  assert.deepEqual(back.commands.slice(0, 2), ['POWR????', 'POWR0   ']);
});

test('a power off kept in /data goes right after a restart, before the other reads', async (t) => {
  const fake = await startFakeSharp();
  t.after(() => fake.close());
  const target = `127.0.0.1_${fake.port}`;
  const data = emptyData();
  data.devices[target] = { id: target, host: '127.0.0.1', port: fake.port, model: undefined };
  data.protect[target] = { power_off: { at: Date.now() - 5_000, sends: 1 } };
  const store = new MemoryStore(data);
  const gladys = createFakeGladys({ selector: SELECTOR, config: { addresses: '' } });
  // The configuration cannot be read: the power off does not wait for it.
  gladys.getConfig = async () => {
    throw new Error('503');
  };
  const app = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store,
    timers,
    timings: FAST,
  });
  registerHandlers(gladys, app);
  t.after(() => app.stop());
  await app.connected();
  await waitFor(() => fake.tv.power === false, 'the power off sent');
  assert.deepEqual(fake.commands.slice(0, 2), ['POWR????', 'POWR0   ']);
  await waitFor(() => !app.data.protect[target], 'confirmed and cleared');
});

test('a power off from /data older than the hold, or dated in the future, is dropped', async (t) => {
  const fake = await startFakeSharp();
  t.after(() => fake.close());
  const target = `127.0.0.1_${fake.port}`;
  const data = emptyData();
  data.devices[target] = { id: target, host: '127.0.0.1', port: fake.port, model: undefined };
  data.protect[target] = {
    power_off: { at: Date.now() - 3 * 60_000, sends: 0 },
    mute: { at: Date.now() + 60_000, sends: 0 },
  };
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { addresses: `127.0.0.1:${fake.port}` },
  });
  const app = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(data),
    timers,
    timings: FAST,
  });
  registerHandlers(gladys, app);
  t.after(() => app.stop());
  await gladys.connect();
  await waitFor(() => linkOf(app)?.connected, 'connected');
  await settle(50);
  assert.equal(fake.writes('POWR0').length, 0);
  assert.equal(fake.writes('MUTE').length, 0);
});

test('acknowledged power off, TV still on just after: sent again, 3 sends at most', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await createDevice(gladys, id);
  fake.override.set('POWR0   ', 'OK');
  const ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  assert.match(ack.error, /Sent, without confirmation/);
  await waitFor(() => fake.writes('POWR0').length === 3, 'three sends');
  await settle(100);
  assert.equal(fake.writes('POWR0').length, 3, 'never more than three');
});

test('acknowledged power off, TV seen on later: never fought', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { timings: { protectRecheck: 100 } });
  const device = await createDevice(gladys, id);
  // OK, but the TV goes off only after a while (no read can tell in the budget).
  fake.override.set('POWR0   ', () => {
    setTimeout(() => (fake.tv.power = false), 1);
    return 'OK\r';
  });
  fake.override.set('POWR????', 'silent');
  const ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  assert.equal(app.data.protect[`127.0.0.1_${fake.port}`]?.power_off?.acked, true, 'OK kept');
  fake.override.delete('POWR0   ');
  // Turned on again from the remote meanwhile, seen at the next connection: left alone.
  await settle(150);
  fake.tv.power = true;
  fake.override.delete('POWR????');
  await waitFor(() => linkOf(app).connected, 'connected again');
  await settle(100);
  assert.equal(fake.writes('POWR0').length, 1);
  assert.equal(app.data.protect[`127.0.0.1_${fake.port}`], undefined);
});

test('power off never acknowledged (connection lost): sent again on the next connection', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { timings: { commandBudget: 700 } });
  const device = await createDevice(gladys, id);
  fake.override.set('POWR0   ', 'close');
  const ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  fake.override.delete('POWR0   ');
  await waitFor(() => fake.tv.power === false, 'sent again after the reconnection');
  await waitFor(() => !app.hasProtect(`127.0.0.1_${fake.port}`), 'confirmed');
});

test('a power on that left ends the resend of an earlier power off', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { timings: { commandBudget: 700 } });
  const device = await createDevice(gladys, id);
  fake.override.set('POWR0   ', 'silent');
  await press(gladys, device, 'power_off');
  fake.override.delete('POWR0   ');
  await waitFor(() => linkOf(app).connected, 'connected again');
  // The reconnection sent the power off again (never acknowledged).
  await waitFor(() => fake.tv.power === false, 'the power off resent');
  const on = await press(gladys, device, 'power_on');
  assert.equal(on.success, true, on.error);
  await settle(100);
  assert.equal(fake.tv.power, true);
  assert.equal(app.hasProtect(`127.0.0.1_${fake.port}`), false);
});

test('a full queue never blocks a power off', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  const device = await createDevice(gladys, id);
  const link = linkOf(app);
  fake.override.set('VOLM????', 'silent');
  const reads = Array.from({ length: 40 }, () =>
    link.session.request({ text: 'VOLM????', query: true }, 2_000).catch(() => {}),
  );
  const off = await press(gladys, device, 'power_off');
  await Promise.all(reads);
  assert.equal(fake.writes('POWR0').length >= 1, true);
  assert.equal(fake.tv.power, false);
  void off;
});

test('scene on 5 slow TVs: all 5 set; one TV failing never stops the others', async (t) => {
  const fakes = [];
  for (let i = 0; i < 5; i += 1) {
    const fake = await startFakeSharp({ latencyMs: 150 });
    t.after(() => fake.close());
    fakes.push(fake);
  }
  fakes[4].override.set('VOLM10  ', 'ERR');
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { addresses: fakes.map((f) => `127.0.0.1:${f.port}`).join(', ') },
  });
  const app = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(),
    timers,
    timings: { ...FAST, requestTimeout: 1_000, preRead: 1_000 },
  });
  registerHandlers(gladys, app);
  t.after(() => app.stop());
  await gladys.connect();
  await waitFor(() => gladys.fake.discoveredDevices.length === 5, 'five TVs', 8_000);
  await waitFor(() => [...app.links.values()].every((l) => l.connected), 'all connected', 8_000);
  const devices = gladys.fake.discoveredDevices;
  for (const d of devices) {
    await gladys.fake.deviceCreated(d);
  }
  const acks = await Promise.all(devices.map((d) => press(gladys, d, 'volume', 10)));
  assert.equal(acks.filter((a) => a.success).length, 4);
  assert.equal(fakes.filter((f) => f.tv.volume === 10).length, 4);
  void buildDevice;
});

test('power off goes before the reads waiting, even with the queue full; a command waiting is dropped', async (t) => {
  const { gladys, id, fake, app } = await setup(t, {
    fakeOptions: { latencyMs: 30 },
    timings: { requestTimeout: 1_000 },
  });
  const device = await createDevice(gladys, id);
  const link = linkOf(app);
  // Two urgent requests ahead of the volume: it is still waiting when the power off comes.
  for (let i = 0; i < 2; i += 1) {
    link.session
      .request({ text: 'MUTE????', query: true }, 5_000, { urgent: true })
      .catch(() => {});
  }
  const volume = press(gladys, device, 'volume', 12);
  await waitFor(() => link.session.waiting.length >= 2, 'the volume waiting');
  // Then the queue filled with reads.
  const reads = Array.from({ length: 40 }, () =>
    link.session.request({ text: 'VOLM????', query: true }, 5_000).catch(() => {}),
  );
  const start = fake.commands.length;
  const off = await press(gladys, device, 'power_off');
  assert.equal(off.success, true, off.error);
  const at = fake.commands.indexOf('POWR0   ', start);
  assert.ok(
    at !== -1 && at - start <= 2,
    `power off sent at once (${at - start} requests before it)`,
  );
  const ack = await volume;
  assert.equal(ack.success, false);
  assert.equal(
    fake.writes('VOLM12').length,
    0,
    'the volume waiting never leaves after the power off',
  );
  await Promise.all(reads);
});

test('a power on that left ends a power off still kept', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  const device = await createDevice(gladys, id);
  fake.override.set('POWR0   ', 'OK');
  await press(gladys, device, 'power_off');
  const target = `127.0.0.1_${fake.port}`;
  assert.equal(app.hasProtect(target), true, 'kept after 3 sends not applied');
  fake.override.delete('POWR0   ');
  const on = await press(gladys, device, 'power_on');
  assert.equal(on.success, true, on.error);
  assert.equal(app.hasProtect(target), false);
});

test('acknowledged power off, TV read on: sent again only on the same connection within protectRecheck', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { timings: { protectRecheck: 300 } });
  await createDevice(gladys, id);
  const link = linkOf(app);
  const target = `127.0.0.1_${fake.port}`;
  const ackedOff = (age, session = link.session) => {
    const pending = app.setProtect(target, 'power_off');
    Object.assign(pending, {
      sends: 1,
      sentSeq: link.seq.value,
      sentAt: app.now() - age,
      acked: true,
      session,
    });
  };
  // Same connection, past the window: turned on again by someone, not fought.
  ackedOff(400);
  await link.read('power', 300);
  await settle(50);
  assert.equal(fake.writes('POWR0').length, 0, 'past the window');
  assert.equal(app.hasProtect(target), false);
  // Inside the window, but sent on an earlier connection: not fought either.
  ackedOff(0, {});
  await link.read('power', 300);
  await settle(50);
  assert.equal(fake.writes('POWR0').length, 0, 'another connection');
  assert.equal(app.hasProtect(target), false);
  // Same connection, inside the window: not applied, sent again.
  ackedOff(0);
  await link.read('power', 300);
  await waitFor(() => fake.writes('POWR0').length === 1, 'sent again');
});

test('a power off acknowledged (OK) before a restart is never sent again after it', async (t) => {
  // Turned on again from the remote meanwhile.
  const fake = await startFakeSharp({ power: true });
  t.after(() => fake.close());
  const target = `127.0.0.1_${fake.port}`;
  const data = emptyData();
  data.devices[target] = { id: target, host: '127.0.0.1', port: fake.port, model: undefined };
  data.protect[target] = { power_off: { at: Date.now() - 5_000, sends: 1, acked: true } };
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { addresses: `127.0.0.1:${fake.port}` },
  });
  const app = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(data),
    timers,
    timings: FAST,
  });
  registerHandlers(gladys, app);
  t.after(() => app.stop());
  await app.connected();
  await waitFor(() => linkOf(app)?.connected, 'connected');
  await waitFor(() => !app.hasProtect(target), 'read on: overridden, cleared');
  await settle(100);
  assert.equal(fake.writes('POWR0').length, 0);
  assert.equal(fake.tv.power, true);
});

test('power off answered ERR: done when the TV then reads in standby, refused otherwise', async (t) => {
  const { gladys, id, fake } = await setup(t, { fakeOptions: { power: false } });
  const device = await createDevice(gladys, id);
  fake.override.set('POWR0   ', 'ERR');
  let ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, true, ack.error);
  fake.tv.power = true;
  ack = await press(gladys, device, 'power_off');
  assert.equal(ack.success, false);
  assert.match(ack.error, /Refused by the TV/);
});
