// -----------------------------------------------------------------------------
// The Sharp AQUOS IP control protocol, after the "IP control" / "Controlling
// the TV with a PC" section of the Sharp AQUOS operation manuals (the same
// commands as the RS-232C port): eight ASCII characters ended by a carriage
// return, a four-letter command then a four-character parameter, left
// aligned and padded with spaces ("POWR1   "), "????" as the parameter
// asking the current setting. One command at a time: the TV answers "OK",
// "ERR" (wrong command, value out of range, or not possible now), or the
// value asked, each ended by a carriage return. When an ID is set on the TV,
// it asks "Login:" then "Password:" right after the connection opens.
//
// Pure, untrusted input: every line is bounded, every value parsed strictly
// (a value that does not match exactly is unknown, never 0).
// -----------------------------------------------------------------------------

import { CHANNEL, LIMITS, MAX_INPUTS, VOLUME } from '../constants.js';

/** Text of the TV: printable ASCII and Latin-1 letters only, trimmed, bounded. */
export function cleanText(value, max = LIMITS.name) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value
    .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, '')
    .trim()
    .slice(0, max)
    .trim();
  return text === '' ? undefined : text;
}

const PROMPT = /^\s*(login|password)\s*:\s*$/i;

/**
 * Splits the byte stream into lines (ended by CR, LF or both; empty lines
 * dropped). A login prompt ("Login:", "Password:") comes without a line
 * end: `prompt` tells the one waiting in the buffer. Throws when a line
 * grows beyond LIMITS.frame bytes (not a Sharp TV).
 */
export class LineParser {
  constructor() {
    this.buffer = '';
  }

  push(chunk) {
    const lines = [];
    // latin1: one character per byte, never an exception on bad UTF-8.
    const text = this.buffer + Buffer.from(chunk).toString('latin1');
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (c !== '\r' && c !== '\n') {
        continue;
      }
      const line = text.slice(start, i).trim();
      start = i + 1;
      if (line.length > LIMITS.frame) {
        throw new Error('Line too long');
      }
      if (line !== '') {
        lines.push(line);
      }
    }
    this.buffer = text.slice(start);
    if (this.buffer.length > LIMITS.frame) {
      this.buffer = '';
      throw new Error('Line too long');
    }
    return lines;
  }

  /** 'login' or 'password' when the buffer holds that prompt (consumed), else undefined. */
  takePrompt() {
    const match = PROMPT.exec(this.buffer);
    if (!match) {
      return undefined;
    }
    this.buffer = '';
    return match[1].toLowerCase();
  }
}

/** One line of the TV, as a prompt seen in a line ("Login:" followed by a line end). */
export const promptOf = (line) => PROMPT.exec(line)?.[1].toLowerCase();

const pad = (parameter) => String(parameter).padEnd(4, ' ');

/** A command: `{ text, query: false }` (answered OK / ERR). */
const command = (name, parameter) => ({ text: `${name}${pad(parameter)}`, query: false });
/** A query: `{ text, query: true }` (answered with the value or ERR). */
const query = (name) => ({ text: `${name}????`, query: true });

/** Power "0" / "1" (the identity check: every AQUOS answers it, in network standby too). */
export function parsePower(raw) {
  return raw === '1' ? true : raw === '0' ? false : undefined;
}

/** Mute "1" (on) / "2" (off); "0" is the toggle of the command, never a state. */
export function parseMute(raw) {
  return raw === '1' ? true : raw === '2' ? false : undefined;
}

/** An integer 0..100 written with digits only, else undefined. */
export function parseVolume(raw) {
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return value >= VOLUME.min && value <= VOLUME.max ? value : undefined;
}

/** An AV input number 1..9 (IAVD), else undefined. */
export function parseInput(raw) {
  if (typeof raw !== 'string' || !/^\d$/.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return value >= 1 && value <= MAX_INPUTS ? value : undefined;
}

/** A channel number 1..9999, else undefined. */
export function parseChannel(raw) {
  if (typeof raw !== 'string' || !/^\d{1,4}$/.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return value >= CHANNEL.min && value <= CHANNEL.max ? value : undefined;
}

/** The fields read, with their query and their parser. */
export const FIELDS = Object.freeze({
  power: { query: () => query('POWR'), parse: parsePower },
  volume: { query: () => query('VOLM'), parse: parseVolume },
  mute: { query: () => query('MUTE'), parse: parseMute },
  input: { query: () => query('IAVD'), parse: parseInput },
});

/**
 * The commands sent. Invalid arguments return undefined: nothing out of
 * range is ever written, and never a toggle (MUTE0, ITGD).
 */
export const REQUESTS = Object.freeze({
  query: (field) => FIELDS[field]?.query(),
  model: () => ({ text: 'MNRD1   ', query: true }),
  power: (on) => (typeof on === 'boolean' ? command('POWR', on ? 1 : 0) : undefined),
  mute: (on) => (typeof on === 'boolean' ? command('MUTE', on ? 1 : 2) : undefined),
  volume: (value) =>
    Number.isInteger(value) && value >= VOLUME.min && value <= VOLUME.max
      ? command('VOLM', value)
      : undefined,
  input: (input) => (parseInput(String(input)) === input ? command('IAVD', input) : undefined),
  tv: () => command('ITVD', 0),
  channel: (value) => (parseChannel(String(value)) === value ? command('DCCH', value) : undefined),
  channelUp: () => command('CHUP', 0),
  channelDown: () => command('CHDW', 0),
  /** Power on by network command: the setting of the TV (RSPW2), sent only from its action. */
  enablePowerOn: () => command('RSPW', 2),
});
