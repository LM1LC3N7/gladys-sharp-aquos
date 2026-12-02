// -----------------------------------------------------------------------------
// The integration: the Sharp AQUOS TVs it knows (typed addresses), one
// persistent TCP connection per TV (src/sharp/link.js), one Gladys device
// per TV, the commands (validated before anything is sent, the volume capped
// by the configuration, serialized per TV, each within the 5 s Gladys waits
// for its ack, confirmed by a read made after it when the TV can tell) and
// the protective commands (power off, mute: never queued, never blocked by
// the cap, kept and sent again while not confirmed). index.js only wires the
// SDK handlers to it (src/handlers.js).
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { addressKey, deviceId, normalizeConfig, parsePlatformId, platformId } from './config.js';
import {
  DEVICE_TYPE,
  FEATURES,
  LIMITS,
  MAX_VOLUME,
  TIMINGS,
  TV_INPUT,
  VOLUME,
} from './constants.js';
import { DeviceError, ERROR_KINDS, monotonic } from './sharp/connection.js';
import { DeviceLink } from './sharp/link.js';
import { REQUESTS, parseChannel, parseInput, parseVolume } from './sharp/protocol.js';
import { T } from './i18n.js';
import { buildDevice, deviceName, featureKey, idsOf, stateList } from './model.js';
import { FileStore, emptyData, loginFingerprint } from './store.js';

const PROTECTIVE_KEYS = Object.freeze([FEATURES.POWER_OFF, FEATURES.MUTE]);

/** The slot of one protective command of one TV (a power off and a mute never share one). */
const protectKey = (target, key) => `${target}#${key}`;

const BUTTONS = new Set([
  FEATURES.POWER_ON,
  FEATURES.POWER_OFF,
  FEATURES.MUTE,
  FEATURES.UNMUTE,
  FEATURES.CHANNEL_UP,
  FEATURES.CHANNEL_DOWN,
]);

/** The protective commands: what they set, and the field that confirms it. */
const PROTECTIVE = Object.freeze({
  [FEATURES.POWER_OFF]: { field: 'power', wanted: false, request: () => REQUESTS.power(false) },
  [FEATURES.MUTE]: { field: 'mute', wanted: true, request: () => REQUESTS.mute(true) },
});

/**
 * The volume of a command, validated strictly: an integer 0..100 given as a
 * number or as a string of digits. null, '', true, 12.5, '12abc' are refused.
 * @returns {number | undefined}
 */
export function parseVolumeCommand(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= VOLUME.min && value <= VOLUME.max
      ? value
      : undefined;
  }
  return typeof value === 'string' ? parseVolume(value.trim()) : undefined;
}

/** The input of a command: "tv", or an input number 1..9 (number or string of digits). */
export function parseInputCommand(value) {
  if (typeof value === 'string' && value.trim().toLowerCase() === TV_INPUT) {
    return TV_INPUT;
  }
  if (typeof value === 'number') {
    return parseInput(String(value)) === value ? value : undefined;
  }
  return typeof value === 'string' ? parseInput(value.trim()) : undefined;
}

/** A channel number 1..9999 (number or string of digits). */
export function parseChannelCommand(value) {
  if (typeof value === 'number') {
    return parseChannel(String(value)) === value ? value : undefined;
  }
  return typeof value === 'string' ? parseChannel(value.trim()) : undefined;
}

const short = (value) =>
  String(value)
    .replace(/[^\x20-\x7e]/g, '')
    .slice(0, 32);

const sleep = (timers, ms) => new Promise((resolve) => timers.setTimeout(resolve, ms));

export class SharpAquosApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'sharp-aquos' }),
    store = new FileStore(),
    now = monotonic,
    wallNow = Date.now,
    timers = globalThis,
    timings = TIMINGS,
    connect,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.wallNow = wallNow;
    this.timers = timers;
    this.timings = timings;
    this.connect = connect;
    /** The configuration read from Gladys; undefined until read once. */
    this.config = undefined;
    this.data = undefined;
    /** /data could not be read: nothing is written over it until it is. */
    this.dataUnreadable = false;
    this.dataTimer = undefined;
    /** addressKey -> DeviceLink */
    this.links = new Map();
    /** target (platform id) -> command queue */
    this.queues = new Map();
    /** platform ids created in Gladys */
    this.created = new Set();
    this.createdStale = false;
    /** target -> timer of the grouped publication of its states */
    this.publishTimers = new Map();
    /** When each state of the last minute was published (this.now()). */
    this.published = [];
    /** target -> { off, mute }: bumped by a power off / a mute */
    this.epochs = new Map();
    /** slot -> pending protective { target, kind, at, wallAt, sends, sentSeq, sentAt, acked, session } */
    this.protect = new Map();
    /** slots whose protective send is running */
    this.protectSending = new Set();
    /** target -> timers of the follow-up reads */
    this.followUps = new Map();
    /** target -> { timer }: the wake-up check chain after a Power on */
    this.wakeChecks = new Map();
    /** target -> until when (this.now()) a Power on of Gladys is followed */
    this.wakeWindows = new Map();
    this.wakeCapping = new Set();
    /**
     * target -> full hash of the credentials the TV refused in this process
     * (memory only); /data keeps an 8-bit fingerprint for after a restart.
     */
    this.refusedExact = new Map();
    /**
     * target -> full hash (memory only) of the credentials blocked by the
     * fingerprint of /data after a restart: other credentials are tried.
     */
    this.refusedSeen = new Map();
    this.generation = 0;
    this.tickTimer = undefined;
    this.persistTimer = undefined;
    this.configTimer = undefined;
    this.configFailures = 0;
    this.configUnread = false;
    this.lastStatus = undefined;
    this.warned = new Set();
    this.started = false;
  }

  // --- Lifecycle -------------------------------------------------------------

  /** The volume cap now: the configuration, else the last one saved, else the default. */
  get maxVolume() {
    return this.config?.maxVolume ?? this.data?.maxVolume ?? MAX_VOLUME.default;
  }

  /** The credentials now (undefined: none, or invalid). */
  get login() {
    return this.config?.login;
  }

  /**
   * Connected to Gladys (also after every reconnection): the configuration
   * is read; when that fails, the app starts anyway with what /data and
   * Gladys know (created TVs, pending protective commands, last cap), and
   * asks the configuration again at spaced intervals.
   */
  async connected() {
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    let raw;
    try {
      raw = await this.gladys.getConfig();
    } catch (err) {
      this.logger.warn(`Could not read the configuration: ${err.message}`);
      this.configUnread = true;
      await this.start(undefined, { connected: true });
      this.scheduleConfigRetry();
      return;
    }
    this.configFailures = 0;
    this.configUnread = false;
    await this.start(raw, { connected: true });
  }

  scheduleConfigRetry() {
    this.configFailures += 1;
    const delay = Math.min(
      this.timings.configRetryMax,
      this.timings.configRetry * 2 ** Math.min(this.configFailures - 1, 16),
    );
    const generation = this.generation;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = this.timers.setTimeout(async () => {
      this.configTimer = undefined;
      if (generation !== this.generation) {
        return;
      }
      let raw;
      try {
        raw = await this.gladys.getConfig();
      } catch (err) {
        this.logger.warn(`Could not read the configuration again: ${err.message}`);
        if (generation === this.generation) {
          this.scheduleConfigRetry();
        }
        return;
      }
      if (generation !== this.generation) {
        return;
      }
      this.configFailures = 0;
      this.configUnread = false;
      await this.start(raw);
    }, delay);
  }

  /**
   * (Re)start with a configuration (undefined: keep the one known): on every
   * connection to Gladys and on every configuration save. The links are
   * kept (a reconnection to Gladys never drops them); what this app
   * remembered as "already published" is forgotten, since the core forgot
   * it too.
   */
  async start(raw, { connected = false, saved = false } = {}) {
    if (raw !== undefined) {
      this.config = normalizeConfig(raw);
      this.configUnread = false;
      this.timers.clearTimeout(this.configTimer);
      this.configTimer = undefined;
    }
    this.started = true;
    this.timers.clearInterval(this.tickTimer);
    this.tickTimer = this.timers.setInterval(() => this.tick(), this.timings.tick);
    if (connected) {
      this.lastStatus = undefined;
      this.gladys.forgetPublishedStates?.();
    }
    if (!this.data) {
      await this.loadData();
    }
    if (this.config && this.data.maxVolume !== this.config.maxVolume) {
      this.data.maxVolume = this.config.maxVolume;
      this.persist();
    }
    // Links from /data and the configuration first: a pending power off
    // never waits for the list of Gladys devices.
    await this.step('open the links', () => this.syncLinks());
    await this.step('read the Gladys devices', () => this.refreshCreated());
    // A configuration save asks the silent links again (never sooner than the
    // base interval); a reconnection to Gladys does not.
    await this.step('open the links', () => this.syncLinks({ retry: saved }));
    await this.step('publish the devices', () => this.publishDevices());
    await this.step('publish the states', () => this.publishAllStates());
    await this.step('publish the status', () => this.updateStatus());
  }

  async step(name, task) {
    try {
      await task();
    } catch (err) {
      this.logger.warn(`Start: could not ${name}: ${err.message}`);
    }
  }

  /**
   * Reads /data. Unreadable (not missing, not corrupted): empty data in
   * memory, nothing written over the file, read again every 10 s; what it
   * holds is merged once it can be read.
   */
  async loadData() {
    try {
      const loaded = await this.store.load();
      this.dataUnreadable = false;
      if (this.data) {
        this.mergeData(loaded);
      } else {
        this.data = loaded;
        this.restoreProtect();
      }
      if (this.store.corrupted) {
        this.logger.warn('Unreadable /data/sharp-aquos.json moved to sharp-aquos.json.bad');
      }
    } catch (err) {
      if (!this.data) {
        this.data = emptyData();
      }
      if (!this.dataUnreadable) {
        this.logger.warn(`Could not read /data: ${err.message}`);
      }
      this.dataUnreadable = true;
      this.timers.clearTimeout(this.dataTimer);
      const generation = this.generation;
      this.dataTimer = this.timers.setTimeout(() => {
        this.dataTimer = undefined;
        if (generation === this.generation && this.dataUnreadable) {
          this.loadData()
            .then(() => {
              if (!this.dataUnreadable) {
                this.syncLinks();
                return this.publishDevices();
              }
              return undefined;
            })
            .then(() => this.updateStatus())
            .catch(() => {});
        }
      }, this.timings.dataRetry);
    }
  }

  /** /data read late: its TVs, cap, refused logins and pending commands merged into memory. */
  mergeData(loaded) {
    for (const [id, device] of Object.entries(loaded.devices)) {
      const current = this.data.devices[id];
      if (!current) {
        if (Object.keys(this.data.devices).length < LIMITS.devices) {
          this.data.devices[id] = device;
        }
        continue;
      }
      current.model = current.model ?? device.model;
    }
    if (this.data.maxVolume === undefined) {
      this.data.maxVolume = loaded.maxVolume;
    }
    // The salt of the file wins: its fingerprints were made with it.
    const refusedNow = this.data.login.refused;
    this.data.login = loaded.login;
    for (const target of Object.keys(refusedNow)) {
      const exact = this.refusedExact.get(target);
      if (exact) {
        this.data.login.refused[target] = loginFingerprint(this.data.login.salt, exact.login);
      }
    }
    for (const [target, entries] of Object.entries(loaded.protect)) {
      for (const [kind, entry] of Object.entries(entries)) {
        if (!this.protect.has(protectKey(target, kind))) {
          this.data.protect[target] ??= Object.create(null);
          this.data.protect[target][kind] = entry;
        }
      }
    }
    this.restoreProtect();
    this.persist();
  }

  stop() {
    this.started = false;
    this.generation += 1;
    this.timers.clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    this.timers.clearTimeout(this.dataTimer);
    this.dataTimer = undefined;
    for (const link of this.links.values()) {
      link.stop();
    }
    this.links.clear();
    for (const handle of this.publishTimers.values()) {
      this.timers.clearTimeout(handle);
    }
    this.publishTimers.clear();
    for (const target of [...this.followUps.keys()]) {
      this.cancelFollowUps(target);
    }
    for (const target of [...this.wakeChecks.keys()]) {
      this.cancelWakeCheck(target);
    }
    this.wakeWindows.clear();
    for (const queue of this.queues.values()) {
      for (const item of queue.items.splice(0)) {
        item.reject(new DeviceError(ERROR_KINDS.CANCELLED, 'Integration stopping: nothing sent'));
      }
    }
    if (this.persistTimer || this.data) {
      this.timers.clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
      if (this.data && !this.dataUnreadable) {
        // /data written at a clean stop (pending protective commands included).
        return this.store.save(this.data).catch(() => {});
      }
    }
    return Promise.resolve();
  }

  /** The background round: created devices if unread, expired protective commands, status. */
  tick() {
    if (!this.data) {
      return Promise.resolve();
    }
    return Promise.resolve()
      .then(async () => {
        if (this.createdStale) {
          await this.refreshCreated();
          this.syncLinks();
        }
        for (const { target, kind } of [...this.protect.values()]) {
          this.protectExpired(target, kind);
        }
      })
      .then(() => this.updateStatus())
      .catch((err) => this.logger.warn(`Background round failed: ${err.message}`));
  }

  persist() {
    // /data unreadable: checked in the timer, just before the write.
    if (this.persistTimer || !this.data) {
      return;
    }
    this.persistTimer = this.timers.setTimeout(() => {
      this.persistTimer = undefined;
      if (this.dataUnreadable) {
        return;
      }
      this.store
        .save(this.data)
        .catch((err) => this.logger.warn(`Could not save /data: ${err.message}`));
    }, this.timings.persistDelay);
  }

  warnOnce(key, message) {
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.logger.warn(message);
    }
  }

  // --- Login refusals -----------------------------------------------------------

  /** A hash of credentials kept in memory only (full length: a new password is always tried). */
  exactHash(login) {
    return login
      ? createHash('sha256').update(`${login.username}\n${login.password}`).digest('hex')
      : '';
  }

  /** Whether the TV `target` refused the current credentials (no automatic attempt then). */
  loginBlocked(target) {
    const current = this.login;
    const exact = this.refusedExact.get(target);
    if (exact) {
      return exact.hash === this.exactHash(current);
    }
    const fp = this.data?.login.refused[target];
    if (fp === undefined || fp !== loginFingerprint(this.data.login.salt, current)) {
      return false;
    }
    // Refused before a restart: the credentials first seen with that
    // fingerprint are taken as the refused ones; any other seen while the
    // module runs is tried, whatever its fingerprint (a collision 1 time in
    // 256 only blocks the credentials of the restart: "Check" lifts it).
    const seen = this.refusedSeen.get(target);
    if (seen === undefined) {
      this.refusedSeen.set(target, this.exactHash(current));
      return true;
    }
    return seen === this.exactHash(current);
  }

  /** The TV refused `login`: kept (memory, and an 8-bit fingerprint in /data). */
  loginRefused(target, login) {
    this.refusedExact.set(target, { hash: this.exactHash(login), login });
    this.refusedSeen.delete(target);
    this.data.login.refused[target] = loginFingerprint(this.data.login.salt, login) ?? '00';
    this.persist();
  }

  /** The login worked (or none was asked): the refusal is forgotten. */
  loginAccepted(target) {
    this.refusedExact.delete(target);
    this.refusedSeen.delete(target);
    if (this.data?.login.refused[target] !== undefined) {
      delete this.data.login.refused[target];
      this.persist();
    }
  }

  // --- Known TVs -----------------------------------------------------------------

  get devices() {
    return Object.values(this.data?.devices ?? {});
  }

  /** The known TV of a Gladys device, or undefined. */
  deviceOf(gladysDevice) {
    return this.devices.find(
      (device) => idsOf(this.gladys, device).device === gladysDevice?.external_id,
    );
  }

  linkOf(device) {
    return this.links.get(addressKey(device));
  }

  connectedLink(device) {
    const link = this.linkOf(device);
    return link?.connected ? link : undefined;
  }

  /**
   * What is known of a TV: its state when connected, null when it does not
   * answer, undefined when nothing is known yet (first connection in
   * progress, or a connection just lost).
   */
  tvState(device) {
    const link = this.linkOf(device);
    if (link?.connected) {
      return link.tvState();
    }
    return link && link.lastError && !link.connected ? null : undefined;
  }

  /**
   * One link per typed address, per TV created in Gladys, and per TV with a
   * protective command pending. A TV known in /data but neither typed nor
   * created gets no connection.
   */
  syncLinks({ retry = false } = {}) {
    if (!this.started || !this.data) {
      return;
    }
    const wanted = new Map();
    for (const address of this.config?.addresses ?? []) {
      wanted.set(addressKey(address), address);
    }
    for (const device of this.devices) {
      const target = platformId(device);
      if (this.created.has(target) || this.hasProtect(target)) {
        wanted.set(addressKey(device), { host: device.host, port: device.port });
      }
    }
    for (const [key, link] of this.links) {
      if (!wanted.has(key)) {
        link.stop();
        this.links.delete(key);
      }
    }
    for (const [key, address] of wanted) {
      const target = platformId(address);
      const existing = this.links.get(key);
      if (existing) {
        if (existing.refused && !this.loginBlocked(target)) {
          // New credentials: tried at once.
          existing.unblock();
        } else if (retry) {
          existing.retrySoon();
        }
        continue;
      }
      const link = new DeviceLink({
        address,
        logger: this.logger,
        timings: this.timings,
        timers: this.timers,
        now: this.now,
        connect: this.connect,
        login: () => this.login,
        onEvent: (event, source, extra) => this.linkEvent(event, source, extra),
      });
      // Refused before a restart with these same credentials: not sent again by itself.
      link.refused = this.loginBlocked(target);
      this.links.set(key, link);
      link.start();
    }
  }

  linkEvent(event, link, extra) {
    if (this.links.get(link.key) !== link || !this.data) {
      return;
    }
    const target = deviceId(link);
    if (event === 'identified') {
      this.loginAccepted(target);
      const known = this.remember(link);
      if (known) {
        // Pending protective commands go first, before any other read.
        for (const key of PROTECTIVE_KEYS) {
          this.sendProtect(target, key);
        }
      }
    } else if (event === 'up') {
      const known = this.remember(link);
      if (known) {
        this.logger.info(`${deviceName(known)} connected`);
        this.publishDevices().catch((err) =>
          this.logger.warn(`Could not publish the devices: ${err.message}`),
        );
        this.schedulePublish(target, 0);
        this.checkProtect(target);
        this.capInWakeWindow(known, link);
      }
    } else if (event === 'update') {
      const device = this.data.devices[target];
      if (device) {
        if (link.model && link.model !== device.model) {
          this.remember(link);
          this.publishDevices().catch(() => {});
        }
        this.schedulePublish(target);
        this.checkProtect(target);
        this.capInWakeWindow(device, link);
      }
    } else if (event === 'refused') {
      // The credentials of that attempt; changed since: tried again at once.
      this.loginRefused(target, extra);
      if (!this.loginBlocked(target)) {
        link.unblock();
      }
      if (this.data.devices[target]) {
        this.schedulePublish(target, 0);
      }
    } else if (event === 'failed' && this.data.devices[target]) {
      // The TV known at this address does not answer: power 0.
      this.schedulePublish(target, 0);
    }
    this.updateStatus().catch(() => {});
  }

  /** Remembers the TV answering at the address of `link`, with its model. */
  remember(link) {
    const table = this.data.devices;
    const id = deviceId(link);
    let device = Object.hasOwn(table, id) ? table[id] : undefined;
    if (!device) {
      if (Object.keys(table).length >= LIMITS.devices) {
        this.warnOnce('devices', `More than ${LIMITS.devices} TVs: the next ones are ignored`);
        return undefined;
      }
      device = { id, host: link.host, port: link.port, model: undefined };
      table[id] = device;
      this.persist();
    }
    if (link.model && link.model !== device.model) {
      if (device.model) {
        this.logger.warn(
          `${addressKey(device)}: the model changed (${device.model} -> ${link.model})`,
        );
      }
      device.model = link.model;
      this.persist();
    }
    return device;
  }

  async publishDevices() {
    if (!this.data) {
      return;
    }
    await this.gladys.publishDiscoveredDevices(
      this.devices.map((device) => buildDevice(this.gladys, device)),
    );
  }

  /**
   * The TVs created in Gladys. When `getDevices` fails, the list the SDK
   * keeps (`gladys.devices`) is used, and the call is made again at every
   * round until it works. A created TV missing from /data (reset or
   * unreadable) is known again from its external id: same address, same id.
   */
  async refreshCreated() {
    let list;
    try {
      list = await this.gladys.getDevices();
      this.createdStale = false;
    } catch (err) {
      this.createdStale = true;
      if (!Array.isArray(this.gladys.devices)) {
        throw err;
      }
      this.logger.warn(`Could not read the Gladys devices (${err.message}): using the last list`);
      list = this.gladys.devices;
    }
    const prefix = this.gladys.externalIds(DEVICE_TYPE, '').device;
    const created = new Set();
    for (const gladysDevice of Array.isArray(list) ? list : []) {
      const externalId = String(gladysDevice?.external_id ?? '');
      if (!externalId.startsWith(prefix)) {
        continue;
      }
      const address = parsePlatformId(externalId.slice(prefix.length));
      if (!address) {
        continue;
      }
      const id = deviceId(address);
      if (!this.data.devices[id] && Object.keys(this.data.devices).length < LIMITS.devices) {
        this.data.devices[id] = { id, host: address.host, port: address.port, model: undefined };
        this.persist();
      }
      if (this.data.devices[id]) {
        created.add(id);
      }
    }
    this.created = created;
  }

  // --- States --------------------------------------------------------------------

  /** The states of a TV, grouped: at most one publication per `publishDelay`. */
  schedulePublish(target, delay = this.timings.publishDelay) {
    if (this.publishTimers.has(target)) {
      if (delay > 0) {
        return;
      }
      this.timers.clearTimeout(this.publishTimers.get(target));
    }
    const generation = this.generation;
    const handle = this.timers.setTimeout(() => {
      this.publishTimers.delete(target);
      if (generation !== this.generation) {
        return;
      }
      const device = this.data?.devices[target];
      if (device) {
        this.publishStates(device).catch(() => {});
      }
    }, delay);
    this.publishTimers.set(target, handle);
  }

  async publishStates(device) {
    const target = platformId(device);
    if (!this.created.has(target)) {
      return;
    }
    const states = stateList(this.gladys, device, this.tvState(device));
    if (states.length === 0) {
      return;
    }
    // 300 states a minute at most, all TVs together: beyond, later.
    const now = this.now();
    this.published = this.published.filter((at) => now - at < 60_000);
    if (this.published.length + states.length > LIMITS.statesPerMinute) {
      this.schedulePublish(target, 5_000);
      return;
    }
    this.published.push(...states.map(() => now));
    try {
      await this.gladys.publishChangedStates(states);
    } catch (err) {
      this.logger.warn(`Could not publish the states of ${deviceName(device)}: ${err.message}`);
    }
  }

  async publishAllStates() {
    for (const device of this.devices) {
      await this.publishStates(device);
    }
  }

  // --- Commands ------------------------------------------------------------------

  /** Validates a command before anything is queued or sent. */
  validate(key, value) {
    if (key === FEATURES.VOLUME) {
      const volume = parseVolumeCommand(value);
      if (volume === undefined) {
        throw new Error('Invalid volume: an integer from 0 to 100, nothing sent');
      }
      return volume;
    }
    if (key === FEATURES.SOURCE) {
      const input = parseInputCommand(value);
      if (input === undefined) {
        throw new Error('Unknown input: nothing sent');
      }
      return input;
    }
    if (key === FEATURES.CHANNEL) {
      const channel = parseChannelCommand(value);
      if (channel === undefined) {
        throw new Error('Invalid channel: an integer from 1 to 9999, nothing sent');
      }
      return channel;
    }
    if (BUTTONS.has(key)) {
      return undefined;
    }
    throw new Error(`Feature "${short(key)}" cannot be commanded`);
  }

  epoch(target) {
    let epoch = this.epochs.get(target);
    if (!epoch) {
      epoch = { off: 0, mute: 0 };
      this.epochs.set(target, epoch);
    }
    return epoch;
  }

  async setValue(gladysDevice, feature, value) {
    const device = this.deviceOf(gladysDevice);
    if (!device) {
      throw new Error('Unknown device: nothing sent');
    }
    const target = platformId(device);
    const key = featureKey(gladysDevice.external_id, feature?.external_id);
    const checked = this.validate(key, value);
    // The budget runs from the request of Gladys, the wait in the queue included.
    const started = this.now();
    if (PROTECTIVE[key]) {
      return this.runProtective(device, key, started);
    }
    let late = false;
    // Set just before a command leaves: from then on it may have reached the TV.
    const context = { mayHaveSent: false };
    const epoch = { ...this.epoch(target) };
    const run = this.enqueue(target, async () => {
      if (late || this.remaining(started) < 50) {
        late = true;
        throw new DeviceError(ERROR_KINDS.BUDGET, 'No time left for this command, nothing sent');
      }
      return this.command(device, key, checked, { started, context, epoch });
    });
    // Wall-clock timer (not the injectable timers): the ack Gladys waits for.
    let timer;
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(
        () => {
          late = true;
          reject(
            context.mayHaveSent
              ? new DeviceError(ERROR_KINDS.TIMEOUT, 'Sent, without confirmation from the TV', {
                  sent: true,
                })
              : new DeviceError(
                  ERROR_KINDS.BUDGET,
                  'No time left for this command (TV busy), nothing sent',
                ),
          );
        },
        Math.max(0, this.remaining(started)) + 100,
      );
    });
    run.catch(() => {});
    try {
      return await Promise.race([run, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  remaining(started) {
    return this.timings.commandBudget - (this.now() - started);
  }

  /** The command queue of one TV: one command at a time. */
  enqueue(target, task) {
    let queue = this.queues.get(target);
    if (!queue) {
      queue = { running: false, items: [] };
      this.queues.set(target, queue);
    }
    return new Promise((resolve, reject) => {
      queue.items.push({ task, resolve, reject });
      this.drain(queue);
    });
  }

  async drain(queue) {
    if (queue.running) {
      return;
    }
    queue.running = true;
    while (queue.items.length > 0) {
      const item = queue.items.shift();
      try {
        item.resolve(await item.task());
      } catch (err) {
        item.reject(err);
      }
    }
    queue.running = false;
  }

  /**
   * Whether a command queued with `epoch` may still be sent: never after a
   * power off of its TV (nothing queued before a power off goes after it),
   * and an unmute never after a mute.
   */
  stillAllowed(target, epoch, key) {
    const now = this.epoch(target);
    return now.off === epoch.off && (key !== FEATURES.UNMUTE || now.mute === epoch.mute);
  }

  /**
   * Sends one command and waits for its OK. A command that may have reached
   * the TV is never reported as "not sent".
   */
  async send(device, link, request, { started, context, epoch, key, onWrite }) {
    const target = platformId(device);
    try {
      // One request on the wire at a time, never longer than `requestTimeout`,
      // so a power off never waits long.
      return await link.request(
        request,
        Math.min(this.timings.requestTimeout, this.remaining(started)),
        {
          urgent: true,
          beforeSend: () => this.stillAllowed(target, epoch, key),
          onWrite: (seq) => {
            context.mayHaveSent = true;
            onWrite?.(seq);
          },
        },
      );
    } catch (err) {
      if (
        err.kind === ERROR_KINDS.TIMEOUT ||
        err.kind === ERROR_KINDS.CLOSED ||
        (err.sent && err.kind !== ERROR_KINDS.REFUSED)
      ) {
        this.scheduleFollowUps(device);
        throw new DeviceError(ERROR_KINDS.TIMEOUT, 'Sent, without confirmation from the TV', {
          sent: true,
        });
      }
      if (err.kind === ERROR_KINDS.REFUSED) {
        throw new DeviceError(
          ERROR_KINDS.REFUSED,
          `${deviceName(device)} refused it (ERR): the TV is in standby, or this command or value is not available on this model`,
          { sent: true },
        );
      }
      if (err.kind === ERROR_KINDS.CANCELLED) {
        throw new DeviceError(err.kind, 'Overtaken by a power off or a mute: nothing sent');
      }
      if (err.kind === ERROR_KINDS.UNREACHABLE || err.kind === ERROR_KINDS.BUDGET) {
        throw new DeviceError(
          err.kind,
          err.kind === ERROR_KINDS.BUDGET
            ? 'No time left for this command, nothing sent'
            : `${deviceName(device)} is not connected: nothing sent`,
        );
      }
      throw err;
    }
  }

  /**
   * After a command: the field read again. Confirmed when the read shows
   * the value asked; otherwise "sent, not confirmed yet", and the TV is read
   * again later.
   */
  async confirm(device, link, field, wanted, started) {
    const budget = Math.min(this.timings.preRead, this.remaining(started) - 50);
    const read = await link.read(field, budget, { urgent: true });
    if (read && read.value === wanted) {
      return undefined;
    }
    this.scheduleFollowUps(device);
    throw new DeviceError(
      ERROR_KINDS.TIMEOUT,
      read?.value === undefined
        ? 'Sent, without confirmation from the TV'
        : 'Sent, not applied yet by the TV',
      { sent: true },
    );
  }

  unconnected(device) {
    return new DeviceError(
      ERROR_KINDS.UNREACHABLE,
      `${deviceName(device)} is not connected (TV unplugged, IP control off, or standby without network): nothing sent`,
    );
  }

  async command(device, key, value, { started, context, epoch }) {
    const target = platformId(device);
    if (!this.stillAllowed(target, epoch, key)) {
      throw new DeviceError(
        ERROR_KINDS.CANCELLED,
        'Overtaken by a power off or a mute: nothing sent',
      );
    }
    const link = this.connectedLink(device);
    if (!link) {
      throw this.unconnected(device);
    }
    const options = { started, context, epoch, key };
    switch (key) {
      case FEATURES.POWER_ON: {
        this.cancelWakeCheck(target);
        // However slow the wake-up, the first state that shows the TV on
        // above the cap within `wakeWindow` lowers it.
        this.wakeWindows.set(target, this.now() + this.timings.wakeWindow);
        await this.send(device, link, REQUESTS.power(true), {
          ...options,
          // A power on that left ends the resend of an earlier power off.
          onWrite: (seq) => {
            context.writeSeq = seq;
            this.dropProtect(target, FEATURES.POWER_OFF);
          },
        });
        // A TV wakes up at the volume it had: brought back to the cap,
        // within this command first, then in the background. The ack never
        // depends on it.
        const done = await this.capVolume(device, link, epoch, () =>
          Math.min(this.timings.preRead, this.remaining(started) - 100),
        ).catch(() => false);
        if (done) {
          this.wakeWindows.delete(target);
          return undefined;
        }
        this.capAfterWake(device, epoch, 1);
        // Done only when a read after it shows the TV on.
        if (link.tvState().power === true && link.readSeq('power') > context.writeSeq) {
          return undefined;
        }
        return this.confirm(device, link, 'power', true, started);
      }
      case FEATURES.VOLUME: {
        // The cap is read here, just before the command leaves: a
        // configuration saved while the command waited applies.
        const cap = this.maxVolume;
        const wanted = Math.min(value, cap);
        if (wanted < value) {
          this.logger.info(`${deviceName(device)}: volume ${value} capped to ${cap}`);
        }
        await this.send(device, link, REQUESTS.volume(wanted), options);
        return this.confirm(device, link, 'volume', wanted, started);
      }
      case FEATURES.UNMUTE: {
        // Unmuting never makes the TV play above the cap: the volume read
        // just now decides, and is lowered first when above it.
        const budget = Math.min(this.timings.preRead, this.remaining(started) - 200);
        const read = await link.read('volume', budget, { urgent: true });
        if (!read || read.value === undefined) {
          throw new Error(
            read?.refused
              ? `${deviceName(device)}: volume not readable (TV in standby?), nothing sent`
              : `${deviceName(device)}: volume not read, nothing sent`,
          );
        }
        const cap = this.maxVolume;
        if (read.value > cap) {
          this.logger.info(
            `${deviceName(device)}: volume ${read.value} lowered to ${cap} before unmuting`,
          );
          await this.send(device, link, REQUESTS.volume(cap), options);
          // Unmuted only once a read shows the volume at the cap or below.
          const check = await link.read(
            'volume',
            Math.min(this.timings.preRead, this.remaining(started) - 200),
            { urgent: true },
          );
          if (check?.value === undefined || check.value > cap) {
            this.scheduleFollowUps(device);
            throw new DeviceError(
              ERROR_KINDS.TIMEOUT,
              `${deviceName(device)}: volume lowered, not confirmed: not unmuted`,
              { sent: true },
            );
          }
        }
        await this.send(device, link, REQUESTS.mute(false), {
          ...options,
          onWrite: () => this.dropProtect(target, FEATURES.MUTE),
        });
        return this.confirm(device, link, 'mute', false, started);
      }
      case FEATURES.SOURCE:
        if (value === TV_INPUT) {
          // The tuner cannot be read back (IAVD gives the AV inputs only):
          // done on the OK of the TV.
          await this.send(device, link, REQUESTS.tv(), options);
          return undefined;
        }
        await this.send(device, link, REQUESTS.input(value), options);
        return this.confirm(device, link, 'input', value, started);
      case FEATURES.CHANNEL:
        // No channel read back on the AQUOS protocol: done on the OK of the TV.
        await this.send(device, link, REQUESTS.channel(value), options);
        return undefined;
      case FEATURES.CHANNEL_UP:
        await this.send(device, link, REQUESTS.channelUp(), options);
        return undefined;
      case FEATURES.CHANNEL_DOWN:
        await this.send(device, link, REQUESTS.channelDown(), options);
        return undefined;
      default:
        throw new Error(`Feature "${short(key)}" cannot be commanded`);
    }
  }

  // --- Protective commands (power off, mute) ---------------------------------------

  /**
   * A power off or a mute: never queued behind the other commands of the
   * TV (they are cancelled: nothing queued before it goes after it), never
   * blocked by the cap, the configuration or a state read, sent first on
   * the connection. Tried again every 250 ms within the budget while the
   * TV is not connected; then kept (in /data too) and sent when the
   * connection comes back, within `protectHold`. Sent again (3 sends at
   * most) while a read made just after it shows the TV still on (or
   * unmuted).
   */
  async runProtective(device, key, started) {
    const target = platformId(device);
    const epoch = this.epoch(target);
    if (key === FEATURES.POWER_OFF) {
      epoch.off += 1;
      this.cancelWakeCheck(target);
      this.wakeWindows.delete(target);
    } else {
      epoch.mute += 1;
    }
    this.cancelQueued(target);
    const pending = this.setProtect(target, key);
    const generation = this.generation;
    let sent = false;
    while (this.remaining(started) > 300 && generation === this.generation) {
      if (this.protect.get(protectKey(target, key)) !== pending) {
        // Confirmed by a read, or replaced by a newer command that left:
        // success. Expired or dropped otherwise: said so.
        if (pending.outcome === 'confirmed' || pending.outcome === 'replaced') {
          return undefined;
        }
        break;
      }
      const link = this.linkOf(device);
      if (!link?.ready) {
        // Never left to the reconnection backoff: a connection asked now
        // (spaced out by the link), then tried again every 250 ms.
        link?.connectNow();
        await sleep(this.timers, 250);
        continue;
      }
      // At most one request on the wire before it (requestTimeout), then its own answer.
      const outcome = await this.sendProtectOnce(target, link, key, () =>
        Math.min(2 * this.timings.requestTimeout, this.remaining(started) - 250),
      );
      if (outcome === 'done') {
        return undefined;
      }
      if (outcome === 'refused') {
        throw new DeviceError(ERROR_KINDS.REFUSED, 'Refused by the TV (ERR)', { sent: true });
      }
      if (outcome === 'sent') {
        sent = true;
        // The confirmation: a read sent after it.
        const read = await link.read(
          PROTECTIVE[key].field,
          Math.min(this.timings.requestTimeout, this.remaining(started) - 100),
          { protective: true },
        );
        if (this.protectConfirmedBy(target, key, read)) {
          return undefined;
        }
        if (read?.value === undefined || !this.sendsLeft(pending)) {
          break;
        }
        // Read after it, still on (or unmuted): sent again while budget and sends are left.
        continue;
      }
      if (outcome === 'unsent') {
        await sleep(this.timers, 250);
      }
    }
    if (generation === this.generation) {
      this.scheduleFollowUps(device);
    }
    throw new DeviceError(
      sent ? ERROR_KINDS.TIMEOUT : ERROR_KINDS.UNREACHABLE,
      sent
        ? 'Sent, without confirmation from the TV: sent again if a read just after shows it was not applied'
        : `${deviceName(device)} is not connected: kept, sent when the connection comes back (2 minutes at most after a connection attempt)`,
      { sent },
    );
  }

  /**
   * One send of the pending protective command `key` of `target`. 'done'
   * when nothing is left to do (mute or power off refused while the TV is
   * in standby: nothing plays), 'refused' when the TV answered ERR, 'sent' when it left
   * (acked or not), 'unsent' when nothing left.
   */
  async sendProtectOnce(target, link, key, budget) {
    const pending = this.protect.get(protectKey(target, key));
    if (!pending) {
      return 'done';
    }
    if (!this.sendsLeft(pending) || pending.inFlight) {
      // Already going (a send of the background or of an earlier press).
      return 'sent';
    }
    const session = link.session;
    pending.inFlight = true;
    try {
      await link.request(PROTECTIVE[key].request(), budget(), {
        protective: true,
        onWrite: (seq) => {
          pending.sends += 1;
          pending.sentSeq = seq;
          pending.sentAt = this.now();
          pending.acked = false;
          pending.session = session;
          this.saveProtect();
        },
      });
      pending.acked = true;
      this.saveProtect();
      return 'sent';
    } catch (err) {
      if (err.kind === ERROR_KINDS.REFUSED) {
        // ERR to a mute or a power off, then the power read 0: a TV in
        // standby plays nothing, the aim is reached.
        const power = await link.read('power', this.timings.requestTimeout, {
          protective: true,
        });
        if (power?.value === false) {
          this.clearProtect(target, key, 'confirmed');
          return 'done';
        }
        this.logger.warn(`${target}: ${key} refused by the TV (ERR)`);
        this.clearProtect(target, key, 'refused');
        return 'refused';
      }
      return err.sent ? 'sent' : 'unsent';
    } finally {
      pending.inFlight = false;
    }
  }

  /** Whether a pending protective command may be sent again (3 sends at most). */
  sendsLeft(pending) {
    return Boolean(pending) && pending.sends < this.timings.protectSends;
  }

  /** True (and the pending command cleared) when `read`, made after the last send, confirms it. */
  protectConfirmedBy(target, key, read) {
    const pending = this.protect.get(protectKey(target, key));
    if (!pending) {
      return false;
    }
    if (!read || read.value === undefined || read.seq <= pending.sentSeq) {
      return false;
    }
    if (read.value === PROTECTIVE[key].wanted) {
      this.clearProtect(target, key, 'confirmed');
      return true;
    }
    return false;
  }

  /** A new press of `key` on `target`: its own slot (a power off and a mute never replace each other). */
  setProtect(target, key) {
    const previous = this.protect.get(protectKey(target, key));
    if (previous) {
      previous.outcome = 'pressed again';
    }
    const pending = {
      target,
      kind: key,
      at: this.now(),
      wallAt: this.wallNow(),
      // A new press restarts the count: the user asked again.
      sends: 0,
      sentSeq: 0,
      sentAt: undefined,
      acked: false,
      session: undefined,
      outcome: undefined,
    };
    this.protect.set(protectKey(target, key), pending);
    this.saveProtect();
    return pending;
  }

  clearProtect(target, key, outcome) {
    const pending = this.protect.get(protectKey(target, key));
    if (pending) {
      pending.outcome = outcome;
      this.protect.delete(protectKey(target, key));
      this.saveProtect();
    }
  }

  /** A newer command of the target left: the resend of `kind` stops (replaced). */
  dropProtect(target, kind) {
    this.clearProtect(target, kind, 'replaced');
  }

  /** Whether `target` has a pending protective command. */
  hasProtect(target) {
    return PROTECTIVE_KEYS.some((key) => this.protect.has(protectKey(target, key)));
  }

  saveProtect() {
    if (!this.data) {
      return;
    }
    const table = Object.create(null);
    for (const { target, kind, wallAt, sends, acked } of this.protect.values()) {
      table[target] ??= Object.create(null);
      table[target][kind] = { at: wallAt, sends, acked: acked === true };
    }
    this.data.protect = table;
    this.persist();
  }

  /**
   * The pending protective commands of /data, back in memory after a
   * restart: their age from the wall clock (the only clock that survives a
   * restart); a date in the future or older than `protectHold` is dropped.
   * One the TV never acknowledged is sent again once the TV is identified
   * (in doubt, the power off goes); one it acknowledged (OK) is never sent
   * again after a restart: a read on the new connection confirms it, or
   * shows the TV turned on again by someone (not fought).
   */
  restoreProtect() {
    const wall = this.wallNow();
    for (const [target, entries] of Object.entries(this.data?.protect ?? {})) {
      for (const [kind, entry] of Object.entries(entries)) {
        if (this.protect.has(protectKey(target, kind))) {
          continue;
        }
        const age = wall - entry.at;
        if (age < 0 || age > this.timings.protectHold) {
          continue;
        }
        this.protect.set(protectKey(target, kind), {
          target,
          kind,
          at: this.now() - age,
          wallAt: entry.at,
          sends: entry.sends,
          sentSeq: 0,
          sentAt: undefined,
          acked: entry.acked === true,
          session: undefined,
          outcome: undefined,
        });
      }
    }
    this.saveProtect();
  }

  /**
   * Drops a pending command older than `protectHold`. One never sent is
   * kept while the TV is identified (it goes now), and while no connection
   * was tried after the hold: one is asked then, so the reconnection backoff
   * never makes it expire unsent. True when dropped.
   */
  protectExpired(target, key) {
    const pending = this.protect.get(protectKey(target, key));
    if (!pending || this.now() - pending.at <= this.timings.protectHold) {
      return false;
    }
    const device = this.data?.devices[target];
    const link = device && this.linkOf(device);
    if (link && pending.sends === 0 && !link.refused) {
      if (link.ready) {
        return false;
      }
      if (!(link.lastAttempt > pending.at + this.timings.protectHold)) {
        link.connectNow();
        return false;
      }
    }
    this.logger.info(`${target}: ${key} not confirmed, no longer sent again`);
    this.clearProtect(target, key, 'expired');
    return true;
  }

  /**
   * The pending command `key` of `target` sent on the identified link: one
   * never acknowledged by the TV (never sent, no answer, connection lost,
   * restart), or, with `resend`, one a read just after it showed not applied.
   */
  sendProtect(target, key, { resend = false } = {}) {
    const slot = protectKey(target, key);
    const pending = this.protect.get(slot);
    if (
      !pending ||
      pending.inFlight ||
      this.protectExpired(target, key) ||
      this.protectSending.has(slot)
    ) {
      return;
    }
    if (pending.acked && !resend) {
      return;
    }
    const device = this.data?.devices[target];
    const link = device && this.linkOf(device);
    if (!link?.ready || !this.sendsLeft(pending)) {
      return;
    }
    this.protectSending.add(slot);
    this.sendProtectOnce(target, link, key, () => this.timings.requestTimeout)
      .catch(() => {})
      .finally(() => {
        this.protectSending.delete(slot);
        this.scheduleFollowUps(device);
      });
  }

  /** Both protective slots of a TV checked (see checkProtectKey). */
  checkProtect(target) {
    for (const key of PROTECTIVE_KEYS) {
      this.checkProtectKey(target, key);
    }
  }

  /**
   * A state of the TV was read: a pending protective command is confirmed
   * by a read made after its last send. A read showing it not applied
   * sends it again when the TV never acknowledged it, or when the read came
   * on the same connection within `protectRecheck` of an acknowledged send;
   * later (or after a reconnection) the TV was turned on again by someone,
   * and is never fought.
   */
  checkProtectKey(target, key) {
    const pending = this.protect.get(protectKey(target, key));
    if (!pending || pending.inFlight || this.protectExpired(target, key)) {
      return;
    }
    const device = this.data?.devices[target];
    const link = device && this.linkOf(device);
    if (!link?.ready) {
      return;
    }
    if (pending.sends === 0 || !pending.acked) {
      this.sendProtect(target, key);
      return;
    }
    const { field, wanted } = PROTECTIVE[key];
    const state = link.tvState();
    if (field === 'mute' && state.power === false && link.readSeq('power') > pending.sentSeq) {
      // The TV was read in standby after the mute: it plays nothing.
      this.clearProtect(target, key, 'confirmed');
      return;
    }
    if (link.readSeq(field) <= pending.sentSeq) {
      return;
    }
    if (state[field] === wanted) {
      this.clearProtect(target, key, 'confirmed');
    } else if (state[field] === !wanted) {
      const recent =
        pending.session === link.session &&
        this.now() - pending.sentAt <= this.timings.protectRecheck;
      if (recent) {
        this.sendProtect(target, key, { resend: true });
      } else {
        this.logger.info(`${target}: ${key} acknowledged, then changed on the TV: not sent again`);
        this.clearProtect(target, key, 'overridden');
      }
    }
  }

  /** Commands queued for a TV, cancelled by its power off or mute (never sent). */
  cancelQueued(target) {
    const queue = this.queues.get(target);
    if (!queue) {
      return;
    }
    for (const item of queue.items.splice(0)) {
      item.reject(
        new DeviceError(ERROR_KINDS.CANCELLED, 'Overtaken by a power off or a mute: nothing sent'),
      );
    }
  }

  // --- Follow-up reads and the cap after a power on --------------------------------

  /** A command not confirmed: the TV read again 5 s and 20 s after it. */
  scheduleFollowUps(device) {
    const target = platformId(device);
    this.cancelFollowUps(target);
    const generation = this.generation;
    const timers = this.timings.followUps.map((delay) =>
      this.timers.setTimeout(() => {
        const link = this.linkOf(device);
        if (generation === this.generation && link?.ready && link.session) {
          link.readAll(link.session).catch(() => {});
        }
      }, delay),
    );
    this.followUps.set(target, timers);
  }

  cancelFollowUps(target) {
    for (const timer of this.followUps.get(target) ?? []) {
      this.timers.clearTimeout(timer);
    }
    this.followUps.delete(target);
  }

  /**
   * Reads the power and the volume of a TV, and lowers the volume to the
   * cap when the TV is on and above it. True when settled (lowered, or
   * nothing to lower), false when the TV cannot tell yet (waking up). Never
   * after a power off of the TV.
   */
  async capVolume(device, link, epoch, budget) {
    const target = platformId(device);
    if (budget() <= 0 || !link.connected || !this.stillAllowed(target, epoch)) {
      return false;
    }
    const power = await link.read('power', budget(), { urgent: true });
    if (power?.value !== true || budget() <= 0) {
      return false;
    }
    const volume = await link.read('volume', budget(), { urgent: true });
    if (volume?.value === undefined) {
      return false;
    }
    const cap = this.maxVolume;
    if (volume.value <= cap) {
      return true;
    }
    if (budget() <= 0) {
      return false;
    }
    this.logger.info(`${deviceName(device)}: woke up at volume ${volume.value}, lowered to ${cap}`);
    await link.request(REQUESTS.volume(cap), budget(), {
      urgent: true,
      beforeSend: () => this.stillAllowed(target, epoch),
    });
    return true;
  }

  cancelWakeCheck(target) {
    const chain = this.wakeChecks.get(target);
    if (chain) {
      this.timers.clearTimeout(chain.timer);
      this.wakeChecks.delete(target);
    }
  }

  /**
   * After a Power on: the cap checked again every `wakeCheckDelay`
   * (`wakeChecks` times), then every `wakeCheckSlow` until the wake window
   * ends: a TV slow to give its volume is capped as soon as it does.
   */
  capAfterWake(device, epoch, attempt, chain = { timer: undefined }) {
    const target = platformId(device);
    if (attempt === 1) {
      this.cancelWakeCheck(target);
      this.wakeChecks.set(target, chain);
    }
    const current = () => this.wakeChecks.get(target) === chain;
    const until = this.wakeWindows.get(target);
    if (until === undefined || this.now() > until) {
      this.wakeChecks.delete(target);
      this.logger.info(`${deviceName(device)}: volume not confirmed after power on`);
      return;
    }
    const generation = this.generation;
    chain.timer = this.timers.setTimeout(
      () => {
        if (generation !== this.generation || !current()) {
          return;
        }
        this.enqueue(target, async () => {
          const link = this.connectedLink(device);
          if (!link || !current()) {
            return !current();
          }
          return this.capVolume(device, link, epoch, this.deadline(this.timings.preRead));
        })
          .catch(() => false)
          .then((done) => {
            if (!current()) {
              return;
            }
            if (done) {
              this.wakeChecks.delete(target);
              this.wakeWindows.delete(target);
            } else {
              this.capAfterWake(device, epoch, attempt + 1, chain);
            }
          });
      },
      attempt <= this.timings.wakeChecks ? this.timings.wakeCheckDelay : this.timings.wakeCheckSlow,
    );
  }

  deadline(ms) {
    const end = this.now() + ms;
    return () => end - this.now();
  }

  /**
   * Within the window opened by a Power on of Gladys: the first state that
   * shows the TV on with its volume known closes it, after lowering the
   * volume to the cap (through the TV queue) when above.
   */
  capInWakeWindow(device, link) {
    const target = platformId(device);
    const until = this.wakeWindows.get(target);
    if (until === undefined) {
      return;
    }
    if (this.now() > until) {
      this.wakeWindows.delete(target);
      return;
    }
    const { power, volume } = link.tvState();
    if (power !== true || !Number.isInteger(volume) || this.wakeCapping.has(target)) {
      return;
    }
    if (volume <= this.maxVolume) {
      this.wakeWindows.delete(target);
      return;
    }
    this.wakeCapping.add(target);
    const generation = this.generation;
    const epoch = { ...this.epoch(target) };
    this.enqueue(target, async () => {
      const current = this.connectedLink(device);
      if (generation !== this.generation || !current || !this.wakeWindows.has(target)) {
        return false;
      }
      return this.capVolume(device, current, epoch, this.deadline(this.timings.preRead));
    })
      .catch(() => false)
      .then((done) => {
        this.wakeCapping.delete(target);
        if (done) {
          this.wakeWindows.delete(target);
          this.cancelWakeCheck(target);
        }
      });
  }

  // --- Device lifecycle ------------------------------------------------------------

  async deviceCreated(gladysDevice) {
    const device = this.deviceOf(gladysDevice);
    if (!device) {
      return;
    }
    this.created.add(platformId(device));
    this.syncLinks();
    // The SDK forgot what was published for this TV: its current state
    // again (only what the link knows now, never a remembered value).
    await this.publishStates(device);
    await this.updateStatus();
  }

  async deviceDeleted(gladysDevice) {
    const device = this.deviceOf(gladysDevice);
    if (device) {
      this.created.delete(platformId(device));
      this.syncLinks();
      await this.updateStatus();
    }
  }

  // --- Configuration screen buttons -------------------------------------------------

  /** "Check the TVs": the state of each, and one new attempt for a refused login. */
  async checkDevices() {
    const known = [...this.devices];
    for (const address of this.config?.addresses ?? []) {
      if (!known.some((d) => addressKey(d) === addressKey(address))) {
        known.push({ ...address, model: undefined });
      }
    }
    if (known.length === 0) {
      return T.noDevice;
    }
    const lines = known.map((device) => {
      const link = this.linkOf(device);
      const kind = link?.lastError?.kind;
      if (link?.refused) {
        // The button is the user's "try again": one attempt now.
        link.unblock();
        return T.checkLine(deviceName(device), null, 'login_refused');
      }
      return T.checkLine(
        deviceName(device),
        link?.connected ? link.tvState() : null,
        kind === ERROR_KINDS.LOGIN_NEEDED && !link?.connected ? 'login_needed' : undefined,
      );
    });
    return T.check(lines, this.maxVolume);
  }

  /**
   * "Enable power on from Gladys": RSPW2 (power on by network command)
   * written once on each connected TV, only from this button.
   */
  async enablePowerOn() {
    const lines = [];
    for (const device of this.devices) {
      const link = this.connectedLink(device);
      if (!link) {
        lines.push(T.powerOnLine(deviceName(device), 'unreachable'));
        continue;
      }
      try {
        await link.request(REQUESTS.enablePowerOn(), this.timings.requestTimeout, { urgent: true });
        lines.push(T.powerOnLine(deviceName(device), 'done'));
      } catch (err) {
        lines.push(
          T.powerOnLine(
            deviceName(device),
            err.kind === ERROR_KINDS.REFUSED ? 'refused' : err.sent ? 'unsure' : 'unreachable',
          ),
        );
      }
    }
    return lines.length === 0 ? T.noDevice : T.powerOnResult(lines);
  }

  // --- Status ------------------------------------------------------------------------

  /** The typed addresses where no Sharp TV answers yet (login questions apart). */
  silentAddresses() {
    return (this.config?.addresses ?? [])
      .filter((a) => !Object.hasOwn(this.data.devices, deviceId(a)))
      .filter((a) => {
        const link = this.links.get(addressKey(a));
        return (
          link &&
          !link.connected &&
          !link.refused &&
          link.lastError &&
          link.lastError.kind !== ERROR_KINDS.LOGIN_NEEDED
        );
      })
      .map(addressKey);
  }

  async updateStatus() {
    if (!this.started || !this.data) {
      return;
    }
    const notes = [];
    if (this.configUnread) {
      notes.push(T.configUnread);
    }
    if (this.dataUnreadable) {
      notes.push(T.dataUnreadable);
    } else if (this.store.corrupted) {
      notes.push(T.dataReset);
    }
    if (this.config?.invalid > 0) {
      notes.push(T.invalidEntries(this.config.invalid));
    }
    if (this.config?.loginError) {
      notes.push(T.loginInvalid(this.config.loginError));
    }
    const links = [...this.links.values()];
    const refused = links.filter((l) => l.refused).map((l) => l.key);
    if (refused.length > 0) {
      notes.push(T.loginRefused(refused));
    }
    const needed = links
      .filter((l) => !l.connected && !l.refused && l.lastError?.kind === ERROR_KINDS.LOGIN_NEEDED)
      .map((l) => l.key);
    if (needed.length > 0) {
      notes.push(T.loginNeeded(needed));
    }
    const silent = this.silentAddresses();
    if (silent.length > 0) {
      notes.push(T.noAnswerAt(silent));
    }
    const off = this.devices
      .filter((d) => {
        const link = this.linkOf(d);
        return (
          this.created.has(platformId(d)) &&
          this.tvState(d) === null &&
          !link?.refused &&
          link?.lastError?.kind !== ERROR_KINDS.LOGIN_NEEDED
        );
      })
      .map((d) => deviceName(d));
    if (off.length > 0) {
      notes.push(T.unreachable(off));
    }
    // A local integration without an account: "connected" means running; what
    // does not answer is said in the message.
    const status = { connected: true };
    if (notes.length > 0) {
      status.message = {
        en: notes.map((n) => n.en).join(' '),
        fr: notes.map((n) => n.fr).join(' '),
      };
    }
    const key = JSON.stringify(status);
    if (key === this.lastStatus) {
      return;
    }
    try {
      await this.gladys.setConnectionStatus(status.connected, status.message);
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Could not publish the status: ${err.message}`);
    }
  }
}
