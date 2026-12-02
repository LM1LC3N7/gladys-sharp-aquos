// -----------------------------------------------------------------------------
// The configuration: the manifest `config_schema` values, normalized so the
// rest of the code never deals with strings typed in a form. The password
// is never part of an error, a log line or a status.
// -----------------------------------------------------------------------------

import { isIP } from 'node:net';
import { CREDENTIAL_MAX, DEFAULT_PORT, LIMITS, MAX_VOLUME } from './constants.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). No default for the password. */
export const DEFAULT_CONFIG = {
  addresses: '',
  username: '',
  max_volume: MAX_VOLUME.default,
};

/**
 * The address of a TV typed by the user: an IPv4 address, with an optional
 * port (10002 by default; a pasted URL is reduced to its host and port).
 * @returns {{ host: string, port: number } | undefined} undefined when invalid or empty.
 */
export function parseAddress(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/^(?:https?|tcp|telnet):\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
  if (text === '' || text.length > 260) {
    return undefined;
  }
  const match = text.match(/^([^:]+)(?::(\d{1,5}))?$/);
  if (!match) {
    return undefined;
  }
  const host = match[1];
  const port = match[2] === undefined ? DEFAULT_PORT : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined;
  }
  // IPv4 only: the address is the identity of a TV, and a host name next to
  // its IP address would give the same TV twice. Never the "this network",
  // broadcast or multicast addresses.
  if (isIP(host) !== 4) {
    return undefined;
  }
  const [a] = host.split('.').map(Number);
  if (a === 0 || a >= 224) {
    return undefined;
  }
  return { host, port };
}

export const addressKey = ({ host, port }) => (port === DEFAULT_PORT ? host : `${host}:${port}`);

/**
 * The id of the TV at an address: the IP control gives no serial number,
 * so the address is the identity (a fixed IP address, said in the docs).
 */
export const deviceId = ({ host, port }) => `${host}_${port}`;

/** The platform id of a TV (the external id of its Gladys device). */
export const platformId = (address) => deviceId(address);

/** The address of a platform id, or undefined. */
export function parsePlatformId(id) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})_(\d{1,5})$/.exec(String(id ?? ''));
  if (!match) {
    return undefined;
  }
  const address = parseAddress(`${match[1]}:${match[2]}`);
  if (!address || platformId(address) !== id) {
    return undefined;
  }
  return address;
}

/** The volume cap: an integer 1..100; anything unreadable gives the default. */
export function parseMaxVolume(raw) {
  const value = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
  if (raw === null || raw === undefined || typeof raw === 'boolean' || !Number.isFinite(value)) {
    return MAX_VOLUME.default;
  }
  // Rounded down: a cap of 20.7 never lets 21 through.
  return Math.min(MAX_VOLUME.max, Math.max(MAX_VOLUME.min, Math.floor(value)));
}

/**
 * A login ID or password as the TV takes it: printable ASCII only (no CR,
 * LF or control character, which would end the line early), 32 bytes at
 * most. '' when empty, undefined when invalid.
 */
export function parseCredential(raw) {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  // Spaces around a pasted value are dropped; inside, they are kept.
  const text = raw.trim();
  if (text.length > CREDENTIAL_MAX || !/^[\x20-\x7e]*$/.test(text)) {
    return undefined;
  }
  return text;
}

export function normalizeConfig(raw = {}) {
  const c = {
    ...DEFAULT_CONFIG,
    ...Object.fromEntries(Object.entries(raw ?? {}).filter(([, v]) => v != null)),
  };
  const addresses = [];
  const invalid = [];
  for (const entry of String(c.addresses ?? '')
    .split(/[\s,;]+/)
    .filter((e) => e !== '')) {
    const address = parseAddress(entry);
    if (!address) {
      invalid.push(entry);
    } else if (
      !addresses.some((a) => addressKey(a) === addressKey(address)) &&
      addresses.length < LIMITS.addresses
    ) {
      addresses.push(address);
    }
  }
  const username = parseCredential(c.username);
  const password = parseCredential(c.password);
  // A login error is a reason (never the value): the password is never shown.
  let loginError;
  if (username === undefined) {
    loginError = 'username';
  } else if (password === undefined) {
    loginError = 'password';
  } else if (password !== '' && username === '') {
    loginError = 'password_without_username';
  }
  const login = loginError || username === '' ? undefined : { username, password };
  // Only the number of invalid entries is kept: an invalid entry is never shown again.
  return {
    addresses,
    invalid: invalid.length,
    maxVolume: parseMaxVolume(c.max_volume),
    login,
    loginError,
  };
}
