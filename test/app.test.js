// -----------------------------------------------------------------------------
// End to end on the fake TV: discovery, states, commands, the volume cap,
// confirmation, the configuration buttons, restarts.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store.js';
import { createDevice, discovered, linkOf, press, settle, setup, waitFor } from './helpers/app.js';

test('a typed TV appears in Discovery with its model, and its states are published once created', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await discovered(gladys, id);
  assert.match(device.name, /^Sharp AQUOS LC-60LE650 \(127\.0\.0\.1:\d+\)$/);
  assert.equal(device.features.length, 11);
  await createDevice(gladys, id);
  await waitFor(() => gladys.fake.lastState(id('volume')) !== undefined, 'the volume');
  assert.equal(gladys.fake.lastState(id('power')), 1);
  assert.equal(gladys.fake.lastState(id('volume')), 15);
  assert.equal(gladys.fake.lastState(id('muted')), 0);
  assert.equal(gladys.fake.lastState(id('source')), '1');
  assert.ok(fake.queries('POWR').length >= 1);
});

test('a TV in standby: power 0, nothing else published', async (t) => {
  const { gladys, id, fake } = await setup(t, { fakeOptions: { power: false } });
  await createDevice(gladys, id);
  assert.equal(gladys.fake.lastState(id('power')), 0);
  assert.equal(gladys.fake.lastState(id('volume')), undefined);
  assert.equal(fake.queries('VOLM').length, 0);
});

test('volume: capped by max_volume read just before sending, confirmed by a read', async (t) => {
  const { gladys, id, fake, app } = await setup(t, {
    config: undefined,
    gladysOptions: {},
  });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 25 };
  await app.connected();
  const device = await createDevice(gladys, id);
  let ack = await press(gladys, device, 'volume', 50);
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.volume, 25);
  assert.deepEqual(fake.writes('VOLM'), ['VOLM25  ']);
  ack = await press(gladys, device, 'volume', 10);
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.volume, 10);
  for (const bad of [null, '', true, 12.5, '12abc', -1, 101]) {
    ack = await press(gladys, device, 'volume', bad);
    assert.equal(ack.success, false, String(bad));
  }
  assert.equal(fake.writes('VOLM').length, 2);
});

test('volume above the maximum of the TV: ERR said, nothing claimed', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { connect: false });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 100 };
  await gladys.connect();
  const device = await createDevice(gladys, id);
  const ack = await press(gladys, device, 'volume', 80);
  assert.equal(ack.success, false);
  assert.match(ack.error, /refused it \(ERR\)/);
  assert.equal(fake.tv.volume, 15);
  assert.ok(linkOf(app).connected, 'an ERR keeps the connection');
});

test('a value the TV did not apply: "not applied yet", read again later', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await createDevice(gladys, id);
  fake.override.set('VOLM12  ', 'OK');
  const ack = await press(gladys, device, 'volume', 12);
  assert.equal(ack.success, false);
  assert.match(ack.error, /Sent, not applied yet by the TV/);
  const reads = fake.queries('VOLM').length;
  await waitFor(() => fake.queries('VOLM').length > reads, 'a follow-up read');
});

test('unmute lowers a volume above the cap first, then unmutes; never a toggle', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { fakeOptions: { volume: 40, mute: true } });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 20 };
  await app.connected();
  const device = await createDevice(gladys, id);
  const ack = await press(gladys, device, 'unmute');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.volume, 20);
  assert.equal(fake.tv.mute, false);
  const writes = fake.commands.filter((c) => !c.endsWith('????'));
  assert.deepEqual(writes.slice(-2), ['VOLM20  ', 'MUTE2   ']);
  assert.equal(fake.writes('MUTE0').length, 0);
});

test('unmute with the volume unreadable: nothing sent', async (t) => {
  const { gladys, id, fake } = await setup(t, { fakeOptions: { mute: true } });
  const device = await createDevice(gladys, id);
  fake.override.set('VOLM????', 'ERR');
  const ack = await press(gladys, device, 'unmute');
  assert.equal(ack.success, false);
  assert.match(ack.error, /nothing sent/);
  assert.equal(fake.writes('MUTE').length, 0);
  assert.equal(fake.tv.mute, true);
});

test('power on: sent, then a volume above the cap is lowered', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { fakeOptions: { power: false, volume: 45 } });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 20 };
  await app.connected();
  const device = await createDevice(gladys, id);
  const ack = await press(gladys, device, 'power_on');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.power, true);
  assert.equal(fake.tv.volume, 20);
});

test('power on: a TV slow to give its volume is capped as soon as it does', async (t) => {
  const { gladys, id, fake, app } = await setup(t, { fakeOptions: { power: false, volume: 45 } });
  gladys.fake.config = { addresses: `127.0.0.1:${fake.port}`, max_volume: 20 };
  await app.connected();
  const device = await createDevice(gladys, id);
  fake.override.set('VOLM????', 'ERR');
  const ack = await press(gladys, device, 'power_on');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.volume, 45);
  fake.override.delete('VOLM????');
  await waitFor(() => fake.tv.volume === 20, 'the volume lowered after the wake-up');
});

test('input: an AV input is confirmed by a read; the tuner on the OK; an unknown one refused', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await createDevice(gladys, id);
  let ack = await press(gladys, device, 'source', '3');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.input, 3);
  ack = await press(gladys, device, 'source', 'tv');
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.input, 'tv');
  assert.deepEqual(fake.writes('ITVD'), ['ITVD0   ']);
  for (const bad of ['0', '10', 'hdmi', '', null]) {
    ack = await press(gladys, device, 'source', bad);
    assert.equal(ack.success, false, String(bad));
  }
  ack = await press(gladys, device, 'source', '9');
  assert.equal(ack.success, false);
  assert.match(ack.error, /ERR/);
});

test('channel: direct number, up and down; out of range never sent', async (t) => {
  const { gladys, id, fake } = await setup(t);
  const device = await createDevice(gladys, id);
  let ack = await press(gladys, device, 'channel', 12);
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.tv.channel, 12);
  ack = await press(gladys, device, 'channel_up');
  assert.equal(ack.success, true, ack.error);
  ack = await press(gladys, device, 'channel_down');
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(fake.writes('CH'), ['CHUP0   ', 'CHDW0   ']);
  for (const bad of [0, 10000, 1.5, '12a', '']) {
    ack = await press(gladys, device, 'channel', bad);
    assert.equal(ack.success, false, String(bad));
  }
  assert.equal(fake.writes('DCCH').length, 1);
});

test('a command to a TV in standby: ERR said', async (t) => {
  const { gladys, id, fake } = await setup(t, { fakeOptions: { power: false } });
  const device = await createDevice(gladys, id);
  const ack = await press(gladys, device, 'channel_up');
  assert.equal(ack.success, false);
  assert.match(ack.error, /standby/);
  assert.equal(fake.tv.power, false);
});

test('a command to a TV not connected: nothing sent', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  const device = await createDevice(gladys, id);
  await fake.close();
  await waitFor(() => !linkOf(app).connected, 'the link down');
  const ack = await press(gladys, device, 'volume', 10);
  assert.equal(ack.success, false);
  assert.match(ack.error, /is not connected .*: nothing sent/);
});

test('a stalled answer closes the connection (no late answer read as the next one)', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  const device = await createDevice(gladys, id);
  fake.override.set('VOLM12  ', 'silent');
  const ack = await press(gladys, device, 'volume', 12);
  assert.equal(ack.success, false);
  assert.match(ack.error, /Sent, without confirmation/);
  await waitFor(() => fake.device.connections >= 2 && linkOf(app).connected, 'a new connection');
});

test('check button: state and cap; enable power on: RSPW2 only from the button', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  await createDevice(gladys, id);
  assert.equal(fake.writes('RSPW').length, 0, 'never written by itself');
  const check = await app.checkDevices();
  assert.match(check.en, /connected, on, volume 15, not muted · Volume cap: 20/);
  assert.match(check.fr, /connecté, allumé, volume 15/);
  fake.tv.rspw = 0;
  const result = await app.enablePowerOn();
  assert.match(result.en, /power on by network command enabled/);
  assert.deepEqual(fake.writes('RSPW'), ['RSPW2   ']);
  assert.equal(fake.tv.rspw, 2);
});

test('a created TV is known again after /data is lost (same id, same address)', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  await createDevice(gladys, id);
  // /data lost, and the address no longer typed: the created device keeps its link.
  await app.stop();
  const { SharpAquosApp } = await import('../src/app.js');
  const { FAST, timers, memoryLogger } = await import('./helpers/app.js');
  gladys.fake.config = { addresses: '' };
  const again = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(),
    timers,
    timings: FAST,
  });
  t.after(() => again.stop());
  await again.connected();
  await waitFor(() => linkOf(again)?.connected, 'the created TV connected again');
  assert.ok(again.data.devices[`127.0.0.1_${fake.port}`]);
});

test('an address where no Sharp TV answers: said in the status, nothing in Discovery', async (t) => {
  const { gladys, fake, app } = await setup(t, { connect: false });
  fake.override.set('POWR????', 'hello');
  await gladys.connect();
  await waitFor(() => linkOf(app)?.lastError, 'a failed attempt');
  await settle(20);
  assert.equal(gladys.fake.discoveredDevices.length, 0);
  await app.updateStatus();
  await waitFor(
    () => /No Sharp AQUOS TV answers yet/.test(gladys.fake.connectionStatus?.message?.en ?? ''),
    'the status',
  );
});

test('an OK to a query: out of step, the connection is closed and opened again', async (t) => {
  const { gladys, id, fake, app } = await setup(t);
  await createDevice(gladys, id);
  fake.override.set('VOLM????', 'OK');
  const before = fake.device.connections;
  await linkOf(app).readAll(linkOf(app).session);
  await waitFor(() => fake.device.connections > before, 'a new connection');
});

test('command values parsed strictly before anything is queued', async () => {
  const { parseVolumeCommand, parseInputCommand, parseChannelCommand } =
    await import('../src/app.js');
  assert.equal(parseVolumeCommand(12.5), undefined);
  assert.equal(parseVolumeCommand(' 12 '), 12);
  assert.equal(parseVolumeCommand(true), undefined);
  assert.equal(parseInputCommand('TV'), 'tv');
  assert.equal(parseInputCommand(3), 3);
  assert.equal(parseInputCommand(3.5), undefined);
  assert.equal(parseChannelCommand(12.5), undefined);
  assert.equal(parseChannelCommand('0012'), 12);
});
