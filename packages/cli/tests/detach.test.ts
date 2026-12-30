import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { interactiveHolder } from '@rucher/core';
import { expect, test, vi } from 'vite-plus/test';
import { sessionDetach } from '../src/commands/detach.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

test('detach asks before it interrupts a terminal session', async () => {
  const { carnet, root } = makeCarnet();
  const io = makeIo({ env: { RUCHER_HOME: root, CLAUDE_CONFIG_DIR: root } });
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  await once(child, 'spawn');
  carnet.sessions.attach(SESSION, interactiveHolder(child.pid!, new Date().toISOString()));
  carnet.turn.start(SESSION);

  await expect(sessionDetach(carnet, io, SESSION)).rejects.toThrow('interrupts the running turn');
  const confirm = vi.fn(() => Promise.resolve(false));
  await sessionDetach(carnet, io, SESSION, { confirm });
  expect(child.signalCode).toBeNull();
  expect(carnet.sessions.require(SESSION).attachedTo).not.toBeNull();

  const exited = once(child, 'exit');
  await sessionDetach(carnet, io, SESSION, { yes: true });
  await exited;
  expect(carnet.sessions.require(SESSION).attachedTo).toBeNull();
  expect(io.output.join('')).toContain('detached');
});

test('detach says why a session Rucher did not open stays', async () => {
  const { carnet } = makeCarnet();
  await expect(sessionDetach(carnet, makeIo(), SESSION)).rejects.toThrow(
    /not attached|not opened by Rucher/,
  );
});
