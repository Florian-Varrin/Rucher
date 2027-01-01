import { keysPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, guardServerCall, MEMORY_DB, openDatabase } from '../src/index.ts';
import { GUARDED_HARNESSES } from './guard-harnesses.ts';
import { tempDirectory, workspaceAt } from './helpers.ts';

function serverSession(harness: string) {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const workspace = workspaceAt(root, 'g', [join(root, 'api')]);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace);
  const { id } = carnet.sessions.create({
    id: 'main',
    kind: 'active',
    name: 'shop',
    cwd: root,
    interface: 'rucher',
    harness,
  });
  return { carnet, root, session: id };
}

test.each(GUARDED_HARNESSES)('the server guard reads a call of $dialect.id', (harness) => {
  const { carnet, root, session } = serverSession(harness.dialect.id);
  const agent = carnet.agents.start(session, {
    name: 'look',
    task: 't',
    kind: 'research',
    harness: harness.dialect.id,
  });
  const guard = ([tool, input]: [string, object]) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool,
      input,
      cwd: root,
      access: 'read-only',
      fenced: false,
    });
  expect(guard(harness.write(join(root, 'api', 'a.ts')))?.decision).toBe('deny');
  expect(guard(harness.shell('git commit -m x'))?.decision).toBe('deny');
  expect(guard(harness.read(join(root, 'api', 'a.ts')))).toBeUndefined();
});

test('the server main cannot read keys.json', () => {
  const { carnet, root, session } = serverSession('claude-code');
  const keys = keysPath(rucherPaths(carnet.env).config);
  expect(
    guardServerCall(carnet, {
      session,
      tool: 'Read',
      input: { file_path: keys },
      cwd: root,
      access: 'main',
      fenced: false,
    }),
  ).toMatchObject({ decision: 'deny' });
  expect(
    guardServerCall(carnet, {
      session,
      tool: 'Bash',
      input: { command: `cat ${keys}` },
      cwd: root,
      access: 'main',
      fenced: false,
    }),
  ).toBeUndefined();
});

test('the server guard refuses every call of a harness it cannot read', () => {
  const { carnet, root, session } = serverSession('unregistered');
  expect(
    guardServerCall(carnet, {
      session,
      tool: 'Read',
      input: {},
      cwd: root,
      access: 'main',
      fenced: false,
    }),
  ).toMatchObject({ decision: 'deny' });
  expect(carnet.decisions.list(session)).toEqual([
    expect.objectContaining({ answer: expect.objectContaining({ rule: 'unknown-harness' }) }),
  ]);
});
