import { EventEmitter } from 'node:events';
import { expect, test } from 'vite-plus/test';
import { statusWatch, type KeySource } from '../src/commands/status.ts';
import { isQuitKey, type Key } from '../src/commands/watch-keys.ts';
import { terminalKeys } from '../src/terminal-keys.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

test('q and ctrl-c quit, other keys do nothing', () => {
  expect(isQuitKey({ name: 'q' })).toBe(true);
  expect(isQuitKey({ name: 'c', ctrl: true })).toBe(true);
  expect(isQuitKey({ name: 'c' })).toBe(false);
  expect(isQuitKey({ name: 'n' })).toBe(false);
});

function fakeKeys(): KeySource & { press: (key: Key) => void; closed: number } {
  let listener: (key: Key) => void = () => {};
  const source = {
    closed: 0,
    onKey: (onKey: (key: Key) => void) => {
      listener = onKey;
    },
    close: () => {
      source.closed++;
    },
    press: (key: Key) => listener(key),
  };
  return source;
}

test('q quits the watch and restores the cursor', async () => {
  const { carnet } = makeCarnet();
  const io = makeIo();
  const keys = fakeKeys();
  const done = statusWatch(carnet, io, { session: SESSION, intervalMilliseconds: 5, keys });
  keys.press({ name: 'n' });
  keys.press({ name: 'q' });
  await done;
  expect(keys.closed).toBe(1);
  expect(io.output.at(-1)).toBe('\x1b[?25h');
});

class FakeTerminal extends EventEmitter {
  isTTY = true;
  raw: boolean[] = [];
  paused = false;
  setRawMode(mode: boolean) {
    this.raw.push(mode);
  }
  resume() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
}

test('terminal keys need two TTYs and restore the terminal once, also on exit', () => {
  const owner = new EventEmitter();
  expect(terminalKeys(new FakeTerminal(), { isTTY: false }, owner)).toBeUndefined();
  const pipe = Object.assign(new FakeTerminal(), { isTTY: false });
  expect(terminalKeys(pipe, { isTTY: true }, owner)).toBeUndefined();
  const input = new FakeTerminal();
  const keys = terminalKeys(input, { isTTY: true }, owner);
  const seen: Key[] = [];
  keys?.onKey((key) => seen.push(key));
  input.emit('keypress', 'q', { name: 'q', sequence: 'q' });
  expect(seen).toEqual([{ name: 'q', sequence: 'q' }]);
  keys?.close();
  owner.emit('exit');
  expect(input.raw).toEqual([true, false]);
  expect(input.paused).toBe(true);
  const crashed = new FakeTerminal();
  terminalKeys(crashed, { isTTY: true }, owner);
  owner.emit('exit');
  expect(crashed.raw).toEqual([true, false]);
});
