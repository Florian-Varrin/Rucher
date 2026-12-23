import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { type RunningServer, startServer } from '@rucher/server';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  type DesktopDeps,
  desktopDeps,
  findDesktop,
  openInterface,
} from '../src/commands/desktop.ts';
import { fakeHarness } from '../../server/tests/fake-harness.ts';
import { makeIo, tempDirectory } from './helpers.ts';

const running: RunningServer[] = [];

afterEach(async () => {
  for (const server of running.splice(0)) await server.stop();
});

test('findDesktop looks for an executable rucher-desktop on the PATH', () => {
  const bin = tempDirectory('bin-');
  const other = tempDirectory('other-');
  expect(findDesktop({ PATH: `${other}:${bin}` })).toBeNull();
  const file = join(bin, 'rucher-desktop');
  writeFileSync(file, '#!/bin/sh\n');
  expect(findDesktop({ PATH: `${other}:${bin}` })).toBeNull();
  chmodSync(file, 0o755);
  expect(findDesktop({ PATH: `${other}:${bin}` })).toBe(file);
  expect(findDesktop({})).toBeNull();
});

test('without the app, the terminal chat opens with a hint', async () => {
  const io = makeIo();
  const chats: unknown[] = [];
  const deps: DesktopDeps = {
    find: () => null,
    launch: () => expect.unreachable('no app to launch'),
    chat: (_io, target) => {
      chats.push(target);
      return Promise.resolve(0);
    },
  };
  expect(await openInterface(io, { session: 's1' }, deps)).toBe(0);
  expect(chats).toEqual([{ session: 's1' }]);
  expect(io.errors.join('')).toContain('rucher-desktop is not on the PATH');
});

test('with the app, the session is created in the server and the app launched on it', async () => {
  const io = makeIo();
  const repo = join(tempDirectory('repo-'), 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env: io.env });
  running.push(
    await startServer({
      env: io.env,
      version: '0.0.0-test',
      harness: () => fakeHarness(),
      history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
      pollMs: 20,
      idleMinutes: 0,
    }),
  );
  const launched: { binary: string; args: string[] }[] = [];
  const deps: DesktopDeps = {
    find: () => '/opt/rucher-desktop',
    launch: (binary, args) => launched.push({ binary, args }),
    chat: () => expect.unreachable('the app is there'),
  };
  expect(
    await openInterface(io, { create: { workspace: 'shop', name: 'cache', temp: false } }, deps),
  ).toBe(0);
  expect(launched).toHaveLength(1);
  expect(launched[0]!.binary).toBe('/opt/rucher-desktop');
  expect(launched[0]!.args[0]).toBe('--session');
  expect(launched[0]!.args[1]).toMatch(/^[0-9a-f-]{36}$/);
  expect(io.output.join('')).toContain('opened in rucher-desktop');
});

test('a spawn failure is reported to the caller', async () => {
  const message = await new Promise<string>((resolve) => {
    desktopDeps.launch('/nonexistent/rucher-desktop', [], {}, resolve);
  });
  expect(message).toContain('ENOENT');
});
