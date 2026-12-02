// -----------------------------------------------------------------------------
// What the integration keeps across restarts, in /data (the one writable
// volume, file mode 0600): the known TVs by id (`<host>_<port>`) and their
// model, the last volume cap read from the configuration (used while the
// configuration cannot be read), the protective commands (power off, mute)
// not confirmed yet, and the logins the TVs refused, as a salted 8-bit
// fingerprint of the ID and password (never the password, never enough to
// find it again: only "these credentials were refused, do not send them
// again by yourself").
//
// The tables have no prototype, and a key that is not the id of a valid
// address is never kept.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanText } from './sharp/protocol.js';
import { deviceId, parseAddress, parseMaxVolume, parsePlatformId } from './config.js';
import { LIMITS } from './constants.js';

export const PROTECTIVE_KINDS = Object.freeze(['power_off', 'mute']);

export const emptyData = () => ({
  devices: Object.create(null),
  maxVolume: undefined,
  protect: Object.create(null),
  login: { salt: randomBytes(16).toString('hex'), refused: Object.create(null) },
});

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The salted fingerprint of credentials, truncated to 8 bits (two hex digits). */
export function loginFingerprint(salt, login) {
  if (!login) {
    return undefined;
  }
  return createHash('sha256')
    .update(`${salt}\n${login.username}\n${login.password}`)
    .digest('hex')
    .slice(0, 2);
}

function sanitize(data) {
  const base = emptyData();
  if (!isObject(data)) {
    return base;
  }
  if (data.maxVolume !== undefined && data.maxVolume !== null) {
    base.maxVolume = parseMaxVolume(data.maxVolume);
  }
  const devices = isObject(data.devices) ? data.devices : {};
  for (const [id, device] of Object.entries(devices).slice(0, LIMITS.devices)) {
    if (!isObject(device)) {
      continue;
    }
    const address = parseAddress(`${device.host}:${device.port}`);
    if (!address || deviceId(address) !== id) {
      continue;
    }
    base.devices[id] = {
      id,
      host: address.host,
      port: address.port,
      model: cleanText(device.model),
    };
  }
  // Two slots per TV: a power off and a mute never replace each other.
  const protect = isObject(data.protect) ? data.protect : {};
  for (const [key, entries] of Object.entries(protect).slice(0, LIMITS.devices)) {
    if (!parsePlatformId(key) || !isObject(entries)) {
      continue;
    }
    for (const kind of PROTECTIVE_KINDS) {
      const entry = Object.hasOwn(entries, kind) ? entries[kind] : undefined;
      if (
        isObject(entry) &&
        Number.isFinite(entry.at) &&
        Number.isInteger(entry.sends) &&
        entry.sends >= 0
      ) {
        base.protect[key] ??= Object.create(null);
        // acked: the TV answered OK to the last send (not sent again after a restart).
        base.protect[key][kind] = { at: entry.at, sends: entry.sends, acked: entry.acked === true };
      }
    }
  }
  const login = isObject(data.login) ? data.login : {};
  if (typeof login.salt === 'string' && /^[0-9a-f]{32}$/.test(login.salt)) {
    base.login.salt = login.salt;
    const refused = isObject(login.refused) ? login.refused : {};
    for (const [key, fp] of Object.entries(refused).slice(0, LIMITS.devices)) {
      if (parsePlatformId(key) && typeof fp === 'string' && /^[0-9a-f]{2}$/.test(fp)) {
        base.login.refused[key] = fp;
      }
    }
  }
  return base;
}

export class FileStore {
  constructor({ dir = process.env.DATA_DIR || '/data', name = 'sharp-aquos.json' } = {}) {
    this.dir = dir;
    this.path = join(dir, name);
    /** The file was not JSON: moved aside to `.bad`, the app says so. */
    this.corrupted = false;
  }

  /**
   * The saved data. A missing file gives empty data. A file that is not
   * JSON is moved aside to `sharp-aquos.json.bad` (`corrupted` set). A file
   * that cannot be read (permissions, I/O error) throws: the app never takes
   * it for an empty one and never writes over it.
   */
  async load() {
    let text;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        return emptyData();
      }
      throw err;
    }
    try {
      return sanitize(JSON.parse(text));
    } catch {
      this.corrupted = true;
      const bad = `${this.path}.bad`;
      await rename(this.path, bad).catch(() => {});
      await chmod(bad, 0o600).catch(() => {});
      return emptyData();
    }
  }

  async save(data) {
    await mkdir(this.dir, { recursive: true });
    const temporary = `${this.path}.tmp`;
    await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
    await rename(temporary, this.path);
  }
}

/** For the tests: `failLoad` / `failSave` make the next calls throw. */
export class MemoryStore {
  constructor(data = emptyData()) {
    this.data = JSON.parse(JSON.stringify(data));
    this.saves = 0;
    this.loads = 0;
    this.corrupted = false;
    this.failLoad = 0;
    this.failSave = 0;
  }

  async load() {
    this.loads += 1;
    if (this.failLoad > 0) {
      this.failLoad -= 1;
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    }
    return sanitize(JSON.parse(JSON.stringify(this.data)));
  }

  async save(data) {
    if (this.failSave > 0) {
      this.failSave -= 1;
      throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
    }
    // Through JSON, as the file store: what a restart would read back.
    this.data = JSON.parse(JSON.stringify(data));
    this.saves += 1;
  }
}

export { sanitize as sanitizeData };
