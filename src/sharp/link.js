// -----------------------------------------------------------------------------
// The persistent link with the TV at one address: the TCP connection opened,
// the login when the TV asks for it, the power asked (POWR, the identity
// check of a Sharp TV: it answers in network standby too), the volume, mute
// and input read when the TV is on (and its model once per connection),
// everything read again every 30 s (the TV sends nothing by itself, and
// closes a connection left idle 3 minutes), no byte in 75 s closing the
// connection, and the reconnection spaced out (10 s, then doubled each time
// up to 5 minutes; the count is only reset by a connection that stayed up a
// minute).
//
// A login refused (the TV asks "Login:" again after the password, or closes
// the connection right after it twice in a row) stops the link: no
// automatic attempt until the app lifts it (new credentials, or the "Check"
// button). A refusal needs credentials written on that connection: a
// "Login:" coming late, before them, is a slow TV, never a refusal (the
// connection is opened again, waiting longer for the prompt).
//
// The link knows nothing of Gladys: it reports to the app through `onEvent`
// ('identified', 'up', 'update', 'down', 'failed', 'refused').
// -----------------------------------------------------------------------------

import { DEFAULT_PORT, LIMITS, TIMINGS } from '../constants.js';
import { DeviceError, ERROR_KINDS, monotonic, openSession } from './connection.js';
import { FIELDS, REQUESTS, cleanText } from './protocol.js';

const emptyState = () => ({
  power: undefined,
  volume: undefined,
  mute: undefined,
  input: undefined,
  /** field -> number of the query that read it (0: never read) */
  seq: { power: 0, volume: 0, mute: 0, input: 0 },
});

export class DeviceLink {
  constructor({
    address,
    onEvent = () => {},
    logger,
    timings = TIMINGS,
    timers = globalThis,
    now = monotonic,
    connect,
    login = () => undefined,
  }) {
    this.host = address.host;
    this.port = address.port ?? DEFAULT_PORT;
    this.onEvent = onEvent;
    this.logger = logger;
    this.timings = timings;
    this.timers = timers;
    this.now = now;
    this.connectFn = connect;
    /** The credentials to use now (read at each connection, never kept here). */
    this.loginFn = login;
    this.session = undefined;
    this.connecting = false;
    this.stopped = false;
    /** The login was refused: no automatic attempt until `unblock()`. */
    this.refused = false;
    /** The TV asked for the login after `loginWait`: the next attempts wait `loginWaitLate`. */
    this.slowLogin = false;
    /** Connections closed right after the password, in a row. */
    this.closedAfterLogin = 0;
    this.failures = 0;
    this.connectedAt = undefined;
    this.lastAttempt = -Infinity;
    this.retryTimer = undefined;
    this.retryAt = undefined;
    this.pollTimer = undefined;
    this.frames = [];
    /** When the last line came (this.now()): no line within `silence` closes the connection. */
    this.lastFrameAt = 0;
    /** The read chain running: { session, promise } */
    this.reading = undefined;
    /** The last error of a connection attempt (shown by "Check" and the status). */
    this.lastError = undefined;
    /** The model the TV gave on this connection (asked once while on). */
    this.model = undefined;
    this.modelAsked = false;
    /** Identified on this connection (the power answered). */
    this.identified = false;
    /** The request counter, shared by the sessions of this link (numbers only grow). */
    this.seq = { value: 0 };
    this.state = emptyState();
  }

  get key() {
    return this.port === DEFAULT_PORT ? this.host : `${this.host}:${this.port}`;
  }

  /** Connected, identified and read: every command may go. */
  get connected() {
    return Boolean(this.session?.open) && this.connectedAt !== undefined;
  }

  /** Connected and identified (the power answered): a protective command may go. */
  get ready() {
    return Boolean(this.session?.open) && this.identified;
  }

  /** The state of the TV: { power, volume, mute, input }, each undefined when unknown. */
  tvState() {
    const { power, volume, mute, input } = this.state;
    return { power, volume, mute, input };
  }

  /** The number of the query that read a field (0 when never read). */
  readSeq(field) {
    return this.state.seq[field] ?? 0;
  }

  start() {
    this.stopped = false;
    if (!this.refused) {
      this.connect();
    }
  }

  stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryAt = undefined;
    this.stopTimers();
    const session = this.session;
    this.session = undefined;
    session?.close();
  }

  /** The login refusal lifted (new credentials, "Check" button): one attempt now. */
  unblock() {
    if (!this.refused) {
      return;
    }
    this.refused = false;
    this.closedAfterLogin = 0;
    this.failures = 0;
    if (!this.stopped && !this.session && !this.connecting) {
      this.schedule(0);
    }
  }

  /**
   * A reconnection asked now (configuration saved): skips the backoff,
   * never the base interval since the last attempt.
   */
  retrySoon() {
    if (this.stopped || this.refused || this.session || this.connecting) {
      return;
    }
    const wait = Math.max(0, this.lastAttempt + this.timings.reconnectBase - this.now());
    this.schedule(wait);
  }

  schedule(ms) {
    this.timers.clearTimeout(this.retryTimer);
    this.retryAt = this.now() + ms;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = undefined;
      this.retryAt = undefined;
      this.connect();
    }, ms);
  }

  /**
   * A connection asked now by a protective command (power off, mute):
   * independent of the backoff, but never sooner than `protectConnectGap`
   * after the last attempt (no storm while the user presses again). Never
   * while the login is refused (the same credentials would be sent again).
   */
  connectNow() {
    if (this.stopped || this.refused || this.session || this.connecting) {
      return;
    }
    const now = this.now();
    const at = Math.max(now, this.lastAttempt + this.timings.protectConnectGap);
    if (this.retryAt !== undefined && this.retryAt <= at) {
      return;
    }
    this.schedule(at - now);
  }

  backoff() {
    if (
      this.connectedAt !== undefined &&
      this.now() - this.connectedAt >= this.timings.stableAfter
    ) {
      this.failures = 0;
    }
    this.connectedAt = undefined;
    this.failures += 1;
    return Math.min(
      this.timings.reconnectMax,
      this.timings.reconnectBase * 2 ** Math.min(this.failures - 1, 16),
    );
  }

  resetSessionState() {
    this.identified = false;
    this.model = undefined;
    this.modelAsked = false;
    this.state = emptyState();
  }

  async connect() {
    if (this.stopped || this.refused || this.connecting || this.session) {
      return;
    }
    this.connecting = true;
    this.lastAttempt = this.now();
    let session;
    let credentialsSent = false;
    // Read once per attempt, never kept after it.
    const login = this.loginFn();
    try {
      session = await openSession({
        host: this.host,
        port: this.port,
        timeoutMs: this.timings.connectTimeout,
        connect: this.connectFn,
        now: this.now,
        timers: this.timers,
        login,
        timings: this.slowLogin
          ? {
              ...this.timings,
              loginWait: Math.max(this.timings.loginWait, this.timings.loginWaitLate),
            }
          : this.timings,
        seq: this.seq,
        onClose: () => this.closed(session),
        onFrame: (source) => this.frame(source),
      }).catch((err) => {
        credentialsSent = err.kind === ERROR_KINDS.CLOSED;
        throw err;
      });
      credentialsSent = session.credentialsSent;
      if (this.stopped) {
        session.close();
        return;
      }
      this.session = session;
      this.lastFrameAt = this.now();
      this.resetSessionState();
      // Every AQUOS answers the power, in network standby too: "0" or "1"
      // tells it is one (and that the login, if any, was taken).
      const answer = await this.query(session, 'power');
      if (answer instanceof DeviceError) {
        if (
          answer.kind === ERROR_KINDS.LOGIN_REFUSED ||
          answer.kind === ERROR_KINDS.LOGIN_LATE ||
          answer.kind === ERROR_KINDS.LOGIN_NEEDED
        ) {
          throw answer;
        }
        if (session.lateLogin) {
          throw new DeviceError(ERROR_KINDS.LOGIN_LATE, 'The TV asked for the login late');
        }
        if (!session.open && credentialsSent) {
          throw new DeviceError(ERROR_KINDS.CLOSED, 'Connection closed right after the login');
        }
        throw new DeviceError(ERROR_KINDS.PROTOCOL, 'Not a Sharp AQUOS TV (no power state)');
      }
      if (this.state.power === undefined) {
        throw new DeviceError(ERROR_KINDS.PROTOCOL, 'Not a Sharp AQUOS TV (no power state)');
      }
      this.identified = true;
      this.closedAfterLogin = 0;
      this.onEvent('identified', this);
      await this.readAll(session);
      if (!session.open) {
        throw new DeviceError(ERROR_KINDS.UNREACHABLE, 'Connection closed while reading');
      }
      this.connectedAt = this.now();
      this.lastError = undefined;
      this.startPoll(session);
      this.onEvent('up', this);
    } catch (err) {
      this.lastError = err;
      if (session) {
        // Opened, then not a usable TV: closed, spaced out.
        if (this.session === session) {
          this.session = undefined;
        }
        session.onClose = undefined;
        session.close();
        this.resetSessionState();
      }
      if (err.kind === ERROR_KINDS.LOGIN_LATE) {
        this.slowLogin = true;
      }
      if (err.kind === ERROR_KINDS.CLOSED && credentialsSent) {
        this.closedAfterLogin += 1;
      }
      if (
        err.kind === ERROR_KINDS.LOGIN_REFUSED ||
        this.closedAfterLogin >= LIMITS.closedAfterLogin
      ) {
        this.refused = true;
        this.lastError = new DeviceError(
          ERROR_KINDS.LOGIN_REFUSED,
          'Login ID or password refused by the TV',
        );
        this.logger?.warn?.(`${this.key}: login refused, no new attempt with these credentials`);
        if (!this.stopped) {
          this.onEvent('refused', this, login);
        }
        return;
      }
      if (!this.stopped) {
        const delay = this.backoff();
        this.logger?.debug?.(`${this.key}: ${err.message}, next attempt in ${delay / 1000} s`);
        this.schedule(delay);
        this.onEvent('failed', this, err);
      }
    } finally {
      this.connecting = false;
    }
  }

  /** Reads the TV; one read chain at a time. */
  readAll(session) {
    if (this.reading?.session === session) {
      return this.reading.promise;
    }
    const promise = this.runReadAll(session).finally(() => {
      if (this.reading?.promise === promise) {
        this.reading = undefined;
      }
    });
    this.reading = { session, promise };
    return promise;
  }

  /**
   * One field read on `session` (`options`: the request options, e.g.
   * protective or urgent). Returns `{ value, seq }` (value undefined when
   * unreadable) or the DeviceError.
   */
  async query(session, field, options = {}, timeoutMs = this.timings.requestTimeout) {
    try {
      const answer = await session.request(REQUESTS.query(field), timeoutMs, options);
      const value = FIELDS[field].parse(answer.text);
      this.set(session, field, value, answer.seq);
      return { value, seq: answer.seq };
    } catch (err) {
      if (err instanceof DeviceError && err.kind === ERROR_KINDS.REFUSED) {
        // ERR: not readable now (standby, the tuner shown for the input).
        this.set(session, field, undefined, 0);
      }
      return err;
    }
  }

  async runReadAll(session) {
    const power = await this.query(session, 'power');
    if (power instanceof DeviceError || power.value !== true) {
      return;
    }
    for (const field of ['volume', 'mute', 'input']) {
      if (!session.open) {
        return;
      }
      await this.query(session, field);
    }
    if (!this.modelAsked && session.open) {
      this.modelAsked = true;
      try {
        const answer = await session.request(REQUESTS.model(), this.timings.requestTimeout);
        this.model = cleanText(answer.text);
      } catch {
        // Optional: the name of the device keeps the address only.
      }
    }
  }

  /** A field read: kept with the number of its query; a change reported. */
  set(session, field, value, seq) {
    if (session !== this.session) {
      return;
    }
    const state = this.state;
    const before = state[field];
    state[field] = value;
    state.seq[field] = value === undefined ? 0 : seq;
    if (field === 'power' && value === false) {
      // A TV in standby has no volume, mute or input to read.
      state.volume = undefined;
      state.mute = undefined;
      state.input = undefined;
    }
    if (this.connectedAt !== undefined && (before !== value || seq > 0)) {
      this.onEvent('update', this);
    }
  }

  /**
   * Every line, counted before it is used: a TV flooding the connection is
   * closed, then asked again spaced out.
   */
  frame(session) {
    const now = this.now();
    this.lastFrameAt = now;
    this.frames.push(now);
    while (this.frames.length > 0 && now - this.frames[0] > this.timings.floodWindow) {
      this.frames.shift();
    }
    if (this.frames.length > this.timings.floodFrames) {
      this.logger?.warn?.(`${this.key}: too many lines, connection closed`);
      this.frames = [];
      session.close();
    }
  }

  closed(session) {
    if (session !== this.session) {
      return;
    }
    this.session = undefined;
    this.stopTimers();
    if (session.lateLogin && session.hasCredentials) {
      this.slowLogin = true;
    }
    const wasUp = this.connectedAt !== undefined;
    this.resetSessionState();
    if (this.stopped || !wasUp) {
      // Closed while connecting: connect() fails and spaces the next attempt.
      return;
    }
    const delay = this.backoff();
    this.schedule(delay);
    this.logger?.info?.(`${this.key}: connection lost, next attempt in ${delay / 1000} s`);
    this.onEvent('down', this);
  }

  /** The TV read again every `poll`; no line within `silence` closes the connection. */
  startPoll(session) {
    this.timers.clearTimeout(this.pollTimer);
    this.pollTimer = this.timers.setTimeout(() => {
      this.pollTimer = undefined;
      this.poll(session);
    }, this.timings.poll);
  }

  poll(session) {
    if (session !== this.session || !session.open) {
      return;
    }
    if (this.now() - this.lastFrameAt > this.timings.silence) {
      this.logger?.info?.(`${this.key}: no answer, connection closed`);
      session.close();
      return;
    }
    this.startPoll(session);
    this.readAll(session).catch(() => {});
  }

  stopTimers() {
    this.timers.clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
  }

  /**
   * A request on the open session. A protective one only needs the TV
   * identified; every other one needs the link up. UNREACHABLE (nothing
   * sent) otherwise.
   */
  request(request, timeoutMs, options = {}) {
    const ok = options.protective ? this.ready : this.connected;
    if (!ok) {
      return Promise.reject(
        new DeviceError(ERROR_KINDS.UNREACHABLE, 'Not connected: nothing sent'),
      );
    }
    return this.session.request(request, timeoutMs, options);
  }

  /** One field read now through the open session (protective: only identified needed). */
  read(field, timeoutMs, options = {}) {
    const ok = options.protective ? this.ready : this.connected;
    if (!ok || !(timeoutMs > 0)) {
      return Promise.resolve(undefined);
    }
    return this.query(this.session, field, options, timeoutMs).then((r) =>
      r instanceof DeviceError
        ? r.kind === ERROR_KINDS.REFUSED
          ? { value: undefined, seq: 0, refused: true }
          : undefined
        : r,
    );
  }
}
