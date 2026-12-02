// -----------------------------------------------------------------------------
// Frozen keys (external ids, features, manifest actions), limits and timings.
// Every key here is stored by Gladys or by its users: never rename one.
// -----------------------------------------------------------------------------

/** `gladys.externalIds(DEVICE_TYPE, <host>_<port>)`. */
export const DEVICE_TYPE = 'sharp-aquos';

export const FEATURES = Object.freeze({
  /** Read only: 1 on, 0 standby (or the TV unreachable). */
  POWER: 'power',
  /** Push button: turns the TV on (power on by network command must be enabled on the TV). */
  POWER_ON: 'power_on',
  /** Push button: puts the TV in standby. Protective: never blocked by the volume cap. */
  POWER_OFF: 'power_off',
  /** 0..100 (the scale of the TV, 0..60 on many models), capped by the `max_volume` option. */
  VOLUME: 'volume',
  /** Read only: 1 muted, 0 not muted. */
  MUTED: 'muted',
  /** Push button: mutes the TV. Protective: never blocked by the volume cap. */
  MUTE: 'mute',
  /** Push button: unmutes the TV, after lowering a volume above the cap. */
  UNMUTE: 'unmute',
  /** The input: "tv" (the tuner) or an input number 1..9 (IAVD). */
  SOURCE: 'source',
  /** A channel number, sent with the direct channel command (DCCH). */
  CHANNEL: 'channel',
  /** Push buttons: channel up / down. */
  CHANNEL_UP: 'channel_up',
  CHANNEL_DOWN: 'channel_down',
});

export const ACTIONS = Object.freeze({
  CHECK: 'check_devices',
  ENABLE_POWER_ON: 'enable_power_on',
});

/** The IP control port of the Sharp AQUOS TVs ("Port number" of the IP control setup). */
export const DEFAULT_PORT = 10002;

/** The volume scale the protocol accepts (VOLM); the TV refuses more than its own maximum. */
export const VOLUME = Object.freeze({ min: 0, max: 100 });
/** The cap of the configuration, on the same scale (100: no cap). */
export const MAX_VOLUME = Object.freeze({ min: 1, max: 100, default: 20 });

/** The AV inputs (IAVD 1..9); the tuner is the option "tv" (ITVD). */
export const MAX_INPUTS = 9;
export const TV_INPUT = 'tv';

/** A direct channel number: four parameter characters at most. */
export const CHANNEL = Object.freeze({ min: 1, max: 9999 });

/** The login ID and password typed on the TV: printable ASCII, bounded. */
export const CREDENTIAL_MAX = 32;

export const TIMINGS = Object.freeze({
  /** Opening the TCP connection. */
  connectTimeout: 5_000,
  /** After the connection opened: how long the TV may take to ask "Login:". */
  loginWait: 700,
  /** The same, once a TV asked late on this link (never a refusal: see link.js). */
  loginWaitLate: 3_000,
  /** The "Password:" prompt after the ID, and what the TV says after the password. */
  loginStep: 1_500,
  loginSettle: 300,
  /**
   * One request on the wire. The TV answers within a few hundred ms: past
   * this, the request is stalled, and the connection is closed (the answer
   * of a request carries no name: a late one would be read as the answer of
   * the next request).
   */
  requestTimeout: 1_200,
  /**
   * Gladys waits 5 s for the ack of a command: the whole command (wait in the
   * queue, reads and the confirmation read included) gets `commandBudget`.
   */
  commandBudget: 3_500,
  /** The state read just before a command (the volume before an unmute). */
  preRead: 1_200,
  /**
   * Reconnection: first after `reconnectBase`, then doubled each time up to
   * `reconnectMax`. The count is only reset by a connection that stayed up
   * `stableAfter`.
   */
  reconnectBase: 10_000,
  reconnectMax: 5 * 60_000,
  stableAfter: 60_000,
  /**
   * The state read again this often. It also keeps the connection open: the
   * TV closes it after 3 minutes without a command (Sharp manuals).
   */
  poll: 30_000,
  /** No byte at all within `silence` closes the connection (the polls get answers). */
  silence: 75_000,
  /**
   * After a command not confirmed in its budget: the TV read again after
   * each of these delays (from the command).
   */
  followUps: Object.freeze([5_000, 20_000]),
  /**
   * A protective command (power off, mute) not confirmed is kept this long,
   * in /data too, and sent again (3 sends at most) while not confirmed.
   */
  protectHold: 2 * 60_000,
  protectSends: 3,
  /**
   * A protective command the TV acknowledged ("OK") is sent again only when
   * a read made within this time after it, on the same connection, shows it
   * not applied: a TV seen on later (or after a reconnection) was turned on
   * again by someone, and is never fought.
   */
  protectRecheck: 20_000,
  /** A protective command asks a connection at once, at most this often. */
  protectConnectGap: 2_000,
  /**
   * After a Power on: the cap checked again every `wakeCheckDelay`,
   * `wakeChecks` times, then every `wakeCheckSlow` until `wakeWindow` ends.
   */
  wakeCheckDelay: 2_500,
  wakeChecks: 6,
  wakeCheckSlow: 5_000,
  wakeWindow: 120_000,
  /** The states of one TV are published at most this often. */
  publishDelay: 1_000,
  /** Writes to /data are grouped. */
  persistDelay: 1_000,
  /** /data unreadable (permissions, I/O error): read again after this. */
  dataRetry: 10_000,
  /** The background round: status, created devices read again, expired commands. */
  tick: 30_000,
  /** getConfig() failed: asked again after this, doubled up to `configRetryMax`. */
  configRetry: 5_000,
  configRetryMax: 5 * 60_000,
  /** More lines than this within `floodWindow`: the connection is closed. */
  floodFrames: 300,
  floodWindow: 10_000,
});

export const LIMITS = Object.freeze({
  /** TVs (addresses) known. */
  devices: 20,
  addresses: 20,
  /** Bytes of one answer line. */
  frame: 256,
  /** Requests waiting on one connection (protective commands pass anyway). */
  pending: 32,
  /** Length of a model name. */
  name: 64,
  /** States published a minute, all TVs together. */
  statesPerMinute: 300,
  /** A login refused this many times in a row (connection closed after the password) is a refusal. */
  closedAfterLogin: 2,
});
