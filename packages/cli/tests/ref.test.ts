import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { refAdd, refList, refRemove } from '../src/commands/ref.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

test('rucher ref adds documents from the working folder, lists and removes them', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const io = makeIo({ cwd: root });
  writeFileSync(join(root, 'spec.md'), '# Cache spec\n');
  refAdd(carnet, io, ['spec.md'], {});
  expect(io.output.join('')).toBe(
    `added to the session: #1 Cache spec · ${join(root, 'spec.md')} · 13 B\n`,
  );
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research' });
  writeFileSync(join(root, 'ticket.md'), '# Ticket\n');
  refAdd(carnet, io, ['ticket.md'], { agent: 'cache' });
  io.output.length = 0;
  refList(carnet, io, {});
  expect(io.output.join('')).toContain('#1 Cache spec');
  expect(io.output.join('')).not.toContain('Ticket');
  io.output.length = 0;
  refList(carnet, io, { agent: 'cache' });
  expect(io.output.join('')).toContain('#2 Ticket');
  refRemove(carnet, io, '1', {});
  io.output.length = 0;
  refList(carnet, io, {});
  expect(io.output.join('')).toBe('no reference documents\n');
  expect(() => refAdd(carnet, io, ['none.md'], {})).toThrow('No file');
});
