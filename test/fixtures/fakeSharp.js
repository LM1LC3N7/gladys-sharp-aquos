// -----------------------------------------------------------------------------
// A fake Sharp AQUOS TV on the loopback interface, on the TCP server of the
// test kit, answering as the Sharp manuals describe the IP control: lines of
// 8 characters ended by CR, "OK" / "ERR" / the value asked ("????"), the
// login ("Login:", "Password:") when an ID is set, ERR for everything but
// POWR and RSPW in standby, ERR for a volume above the maximum of the model.
// -----------------------------------------------------------------------------

import { tcpServer } from '../kit/index.mjs';

export async function startFakeSharp({
  power = true,
  volume = 15,
  mute = false,
  input = 1,
  volumeMax = 60,
  login,
  badLogin = 'reprompt',
  model = 'LC-60LE650',
  latencyMs = 0,
  singleClient = false,
  port,
  promptDelayMs = 0,
} = {}) {
  const fake = {
    tv: { power, volume, mute, input, channel: 1, rspw: 2 },
    volumeMax,
    model,
    /** { username, password } set on the TV: the login is asked. */
    login,
    /** 'reprompt' (asks "Login:" again) or 'close' after a wrong password. */
    badLogin,
    /**
     * "Login:" sent this long after the connection (a slow TV); a line
     * received before it is read as the ID (the worst case).
     */
    promptDelayMs,
    /** Every command line received after the login, in order (without CR). */
    commands: [],
    /** Login lines received (ID and password), for the tests that count them. */
    loginLines: [],
    /** command text -> 'silent' | 'close' | answer string (without CR) | function */
    override: new Map(),
    device: undefined,
    get port() {
      return fake.device.port;
    },
    writes(prefix) {
      return fake.commands.filter((c) => c.startsWith(prefix) && !c.endsWith('????'));
    },
    queries(prefix) {
      return fake.commands.filter((c) => c.startsWith(prefix) && c.endsWith('????'));
    },
    close: () => fake.device.close(),
  };

  const handle = (cmd, conn) => {
    fake.commands.push(cmd);
    const special = fake.override.get(cmd);
    if (special === 'silent') {
      return '';
    }
    if (special === 'close') {
      conn.destroy();
      return '';
    }
    if (typeof special === 'function') {
      return special(cmd, fake, conn) ?? '';
    }
    if (typeof special === 'string') {
      return `${special}\r`;
    }
    const name = cmd.slice(0, 4);
    const arg = cmd.slice(4).trim();
    const tv = fake.tv;
    const ok = 'OK\r';
    const err = 'ERR\r';
    if (cmd.length !== 8) {
      return err;
    }
    if (name === 'POWR') {
      if (arg === '????') return `${tv.power ? 1 : 0}\r`;
      if (arg === '0') {
        tv.power = false;
        return ok;
      }
      if (arg === '1' && tv.rspw === 2) {
        tv.power = true;
        return ok;
      }
      return err;
    }
    if (name === 'RSPW') {
      if (['0', '1', '2'].includes(arg)) {
        tv.rspw = Number(arg);
        return ok;
      }
      return err;
    }
    if (!tv.power) {
      return err;
    }
    switch (name) {
      case 'VOLM':
        if (arg === '????') return `${tv.volume}\r`;
        if (/^\d{1,3}$/.test(arg) && Number(arg) <= fake.volumeMax) {
          tv.volume = Number(arg);
          return ok;
        }
        return err;
      case 'MUTE':
        if (arg === '????') return `${tv.mute ? 1 : 2}\r`;
        if (arg === '0') tv.mute = !tv.mute;
        else if (arg === '1') tv.mute = true;
        else if (arg === '2') tv.mute = false;
        else return err;
        return ok;
      case 'IAVD':
        if (arg === '????') return tv.input === 'tv' ? err : `${tv.input}\r`;
        if (/^[1-7]$/.test(arg)) {
          tv.input = Number(arg);
          return ok;
        }
        return err;
      case 'ITVD':
        tv.input = 'tv';
        return ok;
      case 'DCCH':
        if (/^\d{1,3}$/.test(arg) && Number(arg) >= 1 && Number(arg) <= 135) {
          tv.input = 'tv';
          tv.channel = Number(arg);
          return ok;
        }
        return err;
      case 'CHUP':
      case 'CHDW':
        tv.input = 'tv';
        tv.channel += name === 'CHUP' ? 1 : -1;
        return ok;
      case 'MNRD':
        return arg === '1' ? `${fake.model}\r` : err;
      default:
        return err;
    }
  };

  fake.device = await tcpServer({
    latencyMs,
    singleClient,
    port,
    onConnect: (conn) => {
      conn.stage = fake.login ? 'login' : 'ready';
      conn.buffer = '';
      if (fake.login && fake.promptDelayMs > 0) {
        setTimeout(() => conn.stage === 'login' && conn.write('Login:'), fake.promptDelayMs);
        return undefined;
      }
      return fake.login ? 'Login:' : undefined;
    },
    onData: (chunk, conn) => {
      conn.buffer += chunk.toString('latin1');
      let answer = '';
      let index;
      while ((index = conn.buffer.indexOf('\r')) !== -1) {
        const line = conn.buffer.slice(0, index).replace(/\n/g, '');
        conn.buffer = conn.buffer.slice(index + 1);
        if (conn.stage === 'login') {
          fake.loginLines.push(line);
          conn.user = line;
          conn.stage = 'password';
          answer += '\r\nPassword:';
        } else if (conn.stage === 'password') {
          fake.loginLines.push(line);
          if (conn.user === fake.login.username && line === fake.login.password) {
            conn.stage = 'ready';
            answer += '\r\n';
          } else if (fake.badLogin === 'close') {
            conn.destroy();
            return undefined;
          } else {
            conn.stage = 'login';
            answer += '\r\nLogin:';
          }
        } else {
          answer += handle(line, conn);
        }
      }
      return answer === '' ? undefined : answer;
    },
  });
  return fake;
}
