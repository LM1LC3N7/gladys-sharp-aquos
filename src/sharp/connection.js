// -----------------------------------------------------------------------------
// One TCP session with a Sharp AQUOS TV (port 10002): the login when the TV
// asks for it, then one request on the wire at a time (no pipeline), the
// next line answering it. The answers carry no name, so a request without
// its answer in time closes the session: a late answer is never read as the
// answer of the next request.
//
// Bounded: 256 bytes per line (src/sharp/protocol.js), 32 requests waiting,
// each with its own deadline; a request that cannot start before its
// deadline is dropped, never sent late. Protective commands (power off,
// mute) go first and pass even when the queue is full; commands go before
// the state reads waiting. The password is written to the socket only,
// never to a message, a log line or an error.
// -----------------------------------------------------------------------------

import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { LIMITS } from '../constants.js';
import { LineParser, promptOf } from './protocol.js';

export const ERROR_KINDS = Object.freeze({
  /** No connection: nothing was sent. */
  UNREACHABLE: 'unreachable',
  /** Sent, no answer in time: the TV may have done it. */
  TIMEOUT: 'timeout',
  /** The connection closed while the answer was awaited: the TV may have done it. */
  CLOSED: 'closed',
  /** The TV answered ERR. */
  REFUSED: 'refused',
  /** Something answered, but not as a Sharp TV. */
  PROTOCOL: 'protocol',
  /** No time left: nothing was sent. */
  BUDGET: 'budget',
  /** Overtaken by a power off or a mute: nothing was sent. */
  CANCELLED: 'cancelled',
  /** The TV asks for a login ID and none is configured. */
  LOGIN_NEEDED: 'login_needed',
  /** The TV asked for the login again after the password: ID or password refused. */
  LOGIN_REFUSED: 'login_refused',
  /**
   * The TV asked for the login after `loginWait`, before any credentials
   * were written: never a refusal (what was written may have been read as
   * the ID); the link connects again and waits longer for the prompt.
   */
  LOGIN_LATE: 'login_late',
});

export class DeviceError extends Error {
  constructor(kind, message, { sent = false } = {}) {
    super(message);
    this.name = 'DeviceError';
    this.kind = kind;
    this.sent = sent;
  }
}

/** The default connection factory (the tests redirect it to the loopback interface). */
export const createTcpConnection = (options) => net.createConnection(options);

/** The monotonic clock (ms): never jumps with the wall clock. */
export const monotonic = () => performance.now();

/**
 * Opens a session and logs in when the TV asks for it. Rejects with
 * UNREACHABLE when nothing accepts the connection within `timeoutMs`,
 * LOGIN_NEEDED / LOGIN_REFUSED / PROTOCOL / CLOSED from the login.
 * `seq` is the request counter of the link ({ value }), shared by its
 * sessions: a number given on a new session is always higher.
 */
export async function openSession({
  host,
  port,
  timeoutMs,
  connect = createTcpConnection,
  now = monotonic,
  timers = globalThis,
  login,
  timings,
  seq = { value: 0 },
  onClose,
  onFrame,
}) {
  const socket = await new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
      socket?.destroy();
    };
    const timer = setTimeout(
      () => fail(new DeviceError(ERROR_KINDS.UNREACHABLE, 'No connection (timeout)')),
      timeoutMs,
    );
    try {
      socket = connect({ host, port });
    } catch (err) {
      fail(new DeviceError(ERROR_KINDS.UNREACHABLE, `Cannot connect: ${err.message}`));
      return;
    }
    socket.once('error', (err) => {
      fail(new DeviceError(ERROR_KINDS.UNREACHABLE, `No connection (${err.code ?? err.message})`));
    });
    socket.once('connect', () => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.setNoDelay(true);
      // A half-open socket (cable pulled, switch down) is closed by the
      // system too, not only by the silence check of the link.
      socket.setKeepAlive(true, 10_000);
      resolve(socket);
    });
  });
  const session = new Session(socket, { now, timers, seq, onFrame });
  try {
    await session.login(login, timings);
  } catch (err) {
    session.close();
    throw err;
  }
  session.onClose = onClose;
  if (!session.open) {
    throw new DeviceError(
      session.credentialsSent ? ERROR_KINDS.CLOSED : ERROR_KINDS.UNREACHABLE,
      'Connection closed after the login',
    );
  }
  return session;
}

export class Session {
  constructor(socket, { now = monotonic, timers = globalThis, seq = { value: 0 }, onFrame } = {}) {
    this.socket = socket;
    this.now = now;
    this.timers = timers;
    this.seqSource = seq;
    this.onFrame = onFrame;
    this.onClose = undefined;
    this.parser = new LineParser();
    this.closed = false;
    /** The credentials were written: a close before the first answer may be a refusal. */
    this.credentialsSent = false;
    /** Credentials were given for this session (a late prompt is then a slow TV, not a missing ID). */
    this.hasCredentials = false;
    /** A login prompt came after `loginWait` with no credentials written: closed, not a refusal. */
    this.lateLogin = false;
    /** The login phase waiting for a prompt: { resolve } */
    this.promptWaiter = undefined;
    /** The request on the wire. */
    this.current = undefined;
    /** Requests waiting their turn. */
    this.waiting = [];
    socket.on('error', () => {
      // 'close' follows: handled there.
    });
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('close', () => this.closedByPeer());
  }

  get open() {
    return !this.closed && !this.socket.destroyed;
  }

  /** Waits for a login prompt: 'login', 'password', 'closed', or undefined after `ms`. */
  waitPrompt(ms) {
    if (!this.open) {
      return Promise.resolve('closed');
    }
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => {
        this.promptWaiter = undefined;
        resolve(undefined);
      }, ms);
      this.promptWaiter = {
        resolve: (value) => {
          this.timers.clearTimeout(timer);
          this.promptWaiter = undefined;
          resolve(value);
        },
      };
    });
  }

  /**
   * The login, only when the TV asks for it within `loginWait`. The ID and
   * the password are each written once per connection, after their prompt.
   */
  async login(credentials, timings) {
    this.hasCredentials = Boolean(credentials);
    let prompt = await this.waitPrompt(timings.loginWait);
    if (prompt === undefined) {
      // No ID set on the TV: commands are taken at once.
      return;
    }
    if (prompt === 'closed') {
      throw new DeviceError(ERROR_KINDS.UNREACHABLE, 'Connection closed by the TV');
    }
    if (!credentials) {
      throw new DeviceError(ERROR_KINDS.LOGIN_NEEDED, 'The TV asks for a login ID');
    }
    if (prompt === 'login') {
      this.write(`${credentials.username}\r`);
      prompt = await this.waitPrompt(timings.loginStep);
      if (prompt === 'login') {
        throw new DeviceError(ERROR_KINDS.LOGIN_REFUSED, 'Login ID refused by the TV');
      }
      if (prompt === 'closed') {
        this.credentialsSent = true;
        throw new DeviceError(ERROR_KINDS.CLOSED, 'Connection closed during the login');
      }
      if (prompt !== 'password') {
        throw new DeviceError(ERROR_KINDS.PROTOCOL, 'No password prompt after the login ID');
      }
    }
    this.write(`${credentials.password}\r`);
    this.credentialsSent = true;
    // What the TV says after the password: "Login:" again is a refusal; a
    // close is told by the first request (the link counts it).
    const after = await this.waitPrompt(timings.loginSettle);
    if (after === 'login' || after === 'password') {
      throw new DeviceError(ERROR_KINDS.LOGIN_REFUSED, 'Login ID or password refused by the TV');
    }
  }

  write(text) {
    this.socket.write(Buffer.from(text, 'latin1'));
  }

  receive(chunk) {
    if (this.closed) {
      return;
    }
    let lines;
    try {
      lines = this.parser.push(chunk);
    } catch {
      this.close();
      return;
    }
    for (const line of lines) {
      this.onFrame?.(this);
      if (this.closed) {
        return;
      }
      const prompt = promptOf(line);
      if (prompt) {
        this.prompt(prompt);
      } else {
        this.match(line);
      }
      if (this.closed) {
        return;
      }
    }
    const prompt = this.parser.takePrompt();
    if (prompt) {
      this.onFrame?.(this);
      this.prompt(prompt);
    }
  }

  /**
   * A login prompt: awaited during the login. Afterwards, with credentials
   * written on this session, the TV logged it out (refused); without, the
   * TV asked late (or an ID was just set on it): never a refusal, the link
   * connects again and goes through the login then.
   */
  prompt(kind) {
    if (this.promptWaiter) {
      this.promptWaiter.resolve(kind);
      return;
    }
    let error;
    if (this.credentialsSent) {
      error = new DeviceError(ERROR_KINDS.LOGIN_REFUSED, 'The TV asks for the login again', {
        sent: true,
      });
    } else {
      this.lateLogin = true;
      error = this.hasCredentials
        ? new DeviceError(ERROR_KINDS.LOGIN_LATE, 'The TV asked for the login late', { sent: true })
        : new DeviceError(ERROR_KINDS.LOGIN_NEEDED, 'The TV asks for a login ID', { sent: true });
    }
    const current = this.current;
    this.current = undefined;
    if (current) {
      this.timers.clearTimeout(current.timer);
      current.reject(error);
    }
    this.close();
  }

  /** Settles the request on the wire with `line`. Anything unexpected closes the session. */
  match(line) {
    const current = this.current;
    if (!current) {
      // Nothing asked (a line after the password, a stray answer): ignored.
      return;
    }
    if (line === 'ERR') {
      this.settle(current);
      current.reject(
        new DeviceError(ERROR_KINDS.REFUSED, 'Refused by the TV (ERR)', { sent: true }),
      );
      return;
    }
    if ((line === 'OK') !== !current.query) {
      // An OK to a query, or a value to a command: out of step with the TV.
      this.current = undefined;
      this.timers.clearTimeout(current.timer);
      current.reject(
        new DeviceError(ERROR_KINDS.PROTOCOL, 'Unexpected answer from the TV', { sent: true }),
      );
      this.close();
      return;
    }
    this.settle(current);
    current.resolve({ text: current.query ? line : '', seq: current.seq });
  }

  settle(current) {
    this.current = undefined;
    this.timers.clearTimeout(current.timer);
    // The next request goes once the current answer is handled.
    queueMicrotask(() => this.next());
  }

  /**
   * Sends one request (`{ text, query }` of REQUESTS) and resolves with
   * `{ text, seq }`: the value of a query, '' for a command (OK).
   * UNREACHABLE or BUDGET: nothing was sent. After the request left,
   * TIMEOUT or CLOSED mark a request that may have reached the TV (`sent`).
   * `protective` requests go before everything waiting, even when the queue
   * is full; `urgent` ones (commands) before the reads waiting. A request
   * still waiting at its deadline is dropped then, never written. `onWrite`
   * is called just before it is written, with its number; `beforeSend`
   * just before that: when it returns false, the request is dropped,
   * nothing sent (a command overtaken by a power off or a mute).
   */
  request(request, timeoutMs, { urgent = false, protective = false, onWrite, beforeSend } = {}) {
    if (!this.open) {
      return Promise.reject(
        new DeviceError(ERROR_KINDS.UNREACHABLE, 'Not connected: nothing sent'),
      );
    }
    if (!request || typeof request.text !== 'string' || request.text.length !== 8) {
      return Promise.reject(new DeviceError(ERROR_KINDS.PROTOCOL, 'Invalid request: nothing sent'));
    }
    if (!protective && this.waiting.length >= LIMITS.pending) {
      return Promise.reject(
        new DeviceError(ERROR_KINDS.BUDGET, 'Too many requests waiting: nothing sent'),
      );
    }
    if (!(timeoutMs > 0)) {
      return Promise.reject(new DeviceError(ERROR_KINDS.BUDGET, 'No time left: nothing sent'));
    }
    return new Promise((resolve, reject) => {
      const rank = protective ? 2 : urgent ? 1 : 0;
      const item = {
        text: request.text,
        query: request.query === true,
        deadline: this.now() + timeoutMs,
        rank,
        onWrite,
        beforeSend,
        resolve,
        reject,
        timer: undefined,
        seq: 0,
      };
      // Waiting behind the request on the wire: dropped at its own deadline.
      item.timer = this.timers.setTimeout(() => {
        const index = this.waiting.indexOf(item);
        if (index !== -1) {
          this.waiting.splice(index, 1);
          reject(new DeviceError(ERROR_KINDS.BUDGET, 'No time left: nothing sent'));
        }
      }, timeoutMs);
      const index = this.waiting.findIndex((w) => w.rank < rank);
      this.waiting.splice(index === -1 ? this.waiting.length : index, 0, item);
      this.next();
    });
  }

  next() {
    while (!this.current && this.waiting.length > 0 && this.open) {
      const item = this.waiting.shift();
      this.timers.clearTimeout(item.timer);
      const left = item.deadline - this.now();
      if (left <= 0) {
        item.reject(new DeviceError(ERROR_KINDS.BUDGET, 'No time left: nothing sent'));
        continue;
      }
      if (item.beforeSend && !item.beforeSend()) {
        item.reject(new DeviceError(ERROR_KINDS.CANCELLED, 'Cancelled: nothing sent'));
        continue;
      }
      this.current = item;
      this.seqSource.value += 1;
      item.seq = this.seqSource.value;
      item.timer = this.timers.setTimeout(() => {
        if (this.current !== item) {
          return;
        }
        this.current = undefined;
        item.reject(
          new DeviceError(ERROR_KINDS.TIMEOUT, 'Sent, without answer from the TV', { sent: true }),
        );
        // Its answer may still come, and would be read as the answer of the
        // next request: the session is closed, the link opens a new one.
        this.close();
      }, left);
      try {
        item.onWrite?.(item.seq);
        this.write(`${item.text}\r`);
      } catch (err) {
        this.timers.clearTimeout(item.timer);
        this.current = undefined;
        item.reject(new DeviceError(ERROR_KINDS.UNREACHABLE, `Not sent: ${err.message}`));
      }
    }
  }

  closedByPeer() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.promptWaiter?.resolve('closed');
    const current = this.current;
    this.current = undefined;
    if (current) {
      this.timers.clearTimeout(current.timer);
      current.reject(
        new DeviceError(ERROR_KINDS.CLOSED, 'Connection closed before the answer', { sent: true }),
      );
    }
    for (const item of this.waiting.splice(0)) {
      this.timers.clearTimeout(item.timer);
      item.reject(new DeviceError(ERROR_KINDS.UNREACHABLE, 'Connection closed: nothing sent'));
    }
    this.onClose?.();
  }

  close() {
    try {
      this.socket.destroy();
    } catch {
      // Already closed.
    }
    this.closedByPeer();
  }
}
