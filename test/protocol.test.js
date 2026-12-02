// -----------------------------------------------------------------------------
// The protocol, pure: the eight-character requests, the strict parsing of
// the answers, the lines and prompts, the bounds.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LineParser,
  REQUESTS,
  cleanText,
  parseChannel,
  parseInput,
  parseMute,
  parsePower,
  parseVolume,
  promptOf,
} from '../src/sharp/protocol.js';

test('requests: eight characters, the parameter left aligned, never a toggle', () => {
  assert.deepEqual(REQUESTS.power(true), { text: 'POWR1   ', query: false });
  assert.deepEqual(REQUESTS.power(false), { text: 'POWR0   ', query: false });
  assert.deepEqual(REQUESTS.mute(true), { text: 'MUTE1   ', query: false });
  assert.deepEqual(REQUESTS.mute(false), { text: 'MUTE2   ', query: false });
  assert.deepEqual(REQUESTS.volume(25), { text: 'VOLM25  ', query: false });
  assert.deepEqual(REQUESTS.volume(100), { text: 'VOLM100 ', query: false });
  assert.deepEqual(REQUESTS.input(3), { text: 'IAVD3   ', query: false });
  assert.deepEqual(REQUESTS.channel(1234), { text: 'DCCH1234', query: false });
  assert.deepEqual(REQUESTS.query('volume'), { text: 'VOLM????', query: true });
  assert.deepEqual(REQUESTS.enablePowerOn(), { text: 'RSPW2   ', query: false });
  for (const bad of [-1, 101, 1.5, '20', null]) {
    assert.equal(REQUESTS.volume(bad), undefined, String(bad));
  }
  for (const bad of [0, 10, '3', 2.5]) {
    assert.equal(REQUESTS.input(bad), undefined, String(bad));
  }
  for (const bad of [0, 10000, '5']) {
    assert.equal(REQUESTS.channel(bad), undefined, String(bad));
  }
  assert.equal(REQUESTS.power('1'), undefined);
  assert.equal(REQUESTS.mute(0), undefined);
  assert.equal(REQUESTS.query('nope'), undefined);
});

test('answers parsed strictly: unknown is never 0', () => {
  assert.equal(parsePower('1'), true);
  assert.equal(parsePower('0'), false);
  for (const bad of ['', '2', ' 1', 'ERR', undefined]) {
    assert.equal(parsePower(bad), undefined, String(bad));
  }
  assert.equal(parseMute('1'), true);
  assert.equal(parseMute('2'), false);
  assert.equal(parseMute('0'), undefined, '0 is the toggle, never a state');
  assert.equal(parseVolume('0'), 0);
  assert.equal(parseVolume('60'), 60);
  for (const bad of ['', '101', '-1', '1.5', '1e2', 'OK']) {
    assert.equal(parseVolume(bad), undefined, bad);
  }
  assert.equal(parseInput('9'), 9);
  for (const bad of ['0', '10', '', 'a']) {
    assert.equal(parseInput(bad), undefined, bad);
  }
  assert.equal(parseChannel('9999'), 9999);
  assert.equal(parseChannel('0'), undefined);
});

test('lines: CR, LF or both; empty lines dropped; a prompt without line end', () => {
  const parser = new LineParser();
  assert.deepEqual(parser.push(Buffer.from('OK\r\n1\rERR\n\r\n')), ['OK', '1', 'ERR']);
  assert.deepEqual(parser.push(Buffer.from('4')), []);
  assert.deepEqual(parser.push(Buffer.from('2\r')), ['42']);
  assert.deepEqual(parser.push(Buffer.from('\r\nLogin:')), []);
  assert.equal(parser.takePrompt(), 'login');
  assert.equal(parser.takePrompt(), undefined, 'consumed');
  assert.deepEqual(parser.push(Buffer.from('Password: ')), []);
  assert.equal(parser.takePrompt(), 'password');
  assert.equal(promptOf('Login:'), 'login');
  assert.equal(promptOf('login: x'), undefined);
});

test('a line longer than 256 bytes closes (not a Sharp TV)', () => {
  const parser = new LineParser();
  assert.throws(() => parser.push(Buffer.alloc(300, 0x41)), /too long/);
  const other = new LineParser();
  assert.throws(() => other.push(Buffer.from(`${'A'.repeat(300)}\r`)), /too long/);
});

test('text of the TV: control bytes dropped, bounded', () => {
  assert.equal(cleanText('LC-60\u0000LE650\r'), 'LC-60LE650');
  assert.equal(cleanText('   '), undefined);
  assert.equal(cleanText('x'.repeat(100)).length, 64);
  assert.equal(cleanText(12), undefined);
});
