// -----------------------------------------------------------------------------
// On the real clock (sped up 100 times): the TV is read every 30 s,
// measured (never faster, never a cycle late), and stop() leaves no timer.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SharpAquosApp } from '../src/app.js';
import { DeviceLink } from '../src/sharp/link.js';
import { TIMINGS } from '../src/constants.js';
import { registerHandlers } from '../src/handlers.js';
import { MemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/index.mjs';
import { startFakeSharp } from './fixtures/fakeSharp.js';
import { memoryLogger } from './helpers/app.js';

test('the TV is read every 30 s (real clock, sped up)', async (t) => {
  const fake = await startFakeSharp();
  t.after(() => fake.close());
  const clock = realClock({ speed: 100 });
  t.after(() => clock.close());
  const spy = spyOn(DeviceLink.prototype, 'poll', clock);
  t.after(() => spy.restore());
  const gladys = createFakeGladys({
    selector: 'sharp-aquos',
    config: { addresses: `127.0.0.1:${fake.port}` },
  });
  const app = new SharpAquosApp({
    gladys,
    logger: memoryLogger().logger,
    store: new MemoryStore(),
    now: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
    timings: TIMINGS,
  });
  registerHandlers(gladys, app);
  t.after(() => app.stop());
  await gladys.connect();
  await measurePeriod(spy, { count: 4, period: TIMINGS.poll });
  const reads = fake.queries('POWR').length;
  assert.ok(reads >= 4, `${reads} reads`);
  await app.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const after = fake.commands.length;
  await clock.sleep(2 * TIMINGS.poll);
  assert.equal(fake.commands.length, after, 'nothing asked after stop()');
});
