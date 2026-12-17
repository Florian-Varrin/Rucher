import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, openCarnet } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { planFork, planNew, planResume } from '../src/commands/launch.ts';
import { makeIo, tempDirectory, writeConversation } from './helpers.ts';

interface Spawned {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

function shop() {
  const api = join(tempDirectory('repos-'), 'shop-api');
  mkdirSync(join(api, 'src'), { recursive: true });
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const root = createWorkspace('shop', { env, repos: [api] }).runDirectory;
  const carnet = openCarnet({ workspace: 'shop', env });
  return { root, api, env, carnet };
}

function normaliser(ids: string[], paths: Record<string, string>): (text: string) => string {
  return (text) => {
    let result = text;
    ids.forEach((id, index) => {
      result = result
        .replaceAll(id, `<id-${index}>`)
        .replaceAll(id.slice(0, 8), `<short-${index}>`);
    });
    for (const [name, path] of Object.entries(paths).sort((a, b) => b[1].length - a[1].length)) {
      result = result.replaceAll(path, `<${name}>`);
    }
    return result;
  };
}

function captured(launch: Spawned, normalise: (text: string) => string): string {
  const promptIndex = launch.args.indexOf('--append-system-prompt-file');
  const prompt = promptIndex === -1 ? '' : readFileSync(launch.args[promptIndex + 1] ?? '', 'utf8');
  const spawned = {
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd,
    env: Object.fromEntries(Object.entries(launch.env).sort(([a], [b]) => a.localeCompare(b))),
  };
  return normalise(`${JSON.stringify(spawned, null, 2)}\n--- prompt ---\n${prompt}`);
}

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    const { message, hint } = error as { message: string; hint?: string };
    return `error: ${message}${hint ? `\n  ${hint}` : ''}\n`;
  }
  return 'no error';
}

test('launch commands, env, notices and prompt files stay byte-identical', () => {
  const { root, api, env, carnet } = shop();
  const io = () => makeIo({ env, cwd: join(api, 'src') });

  const active = planNew(carnet, io(), {
    kind: 'active',
    name: 'shop-auth',
    passthrough: ['--model', 'opus'],
  });
  const temp = planNew(carnet, io(), { kind: 'temp' });
  const activeId = carnet.sessions.byName('shop-auth')?.id ?? '';
  writeConversation(env, root, activeId);
  carnet.sessions.recordPromptVersion(activeId, 'abcdef012345');

  const resumeIo = io();
  const resumed = planResume(carnet, resumeIo, 'shop-auth', ['-p', 'hi']);
  const freshIo = io();
  const tempId = temp.args[1] ?? '';
  const fresh = planResume(carnet, freshIo, tempId);
  const forked = planFork(carnet, io(), 'shop-auth', { name: 'shop-alt' });
  const activeFork = planFork(carnet, io(), 'shop-auth', { name: 'shop-keep', active: true });

  carnet.sessions.drop(tempId);
  const archivedIo = io();
  const archived = planResume(carnet, archivedIo, tempId);

  const gone = join(tempDirectory('gone-'), 'repo');
  mkdirSync(gone);
  carnet.sessions.create({ id: 'shop-gone-id', kind: 'active', name: 'shop-gone', cwd: gone });
  rmSync(gone, { recursive: true });
  const normalise = normaliser(
    [activeId, tempId, forked.plan.sessionId, activeFork.plan.sessionId],
    {
      root,
      api,
      gone,
      ...env,
      node: process.execPath,
      repository: fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, ''),
    },
  );
  const errors = [
    failure(() => planNew(carnet, io(), { kind: 'active' })),
    failure(() => planNew(carnet, io(), { kind: 'active', name: 'shop-auth' })),
    failure(() => planFork(carnet, io(), 'shop-auth', { active: true })),
    failure(() => planFork(carnet, io(), 'shop-auth', { name: 'shop-auth' })),
    failure(() => planFork(carnet, io(), tempId)),
    failure(() => planResume(carnet, io(), 'shop-gone')),
  ];

  expect(captured(active, normalise)).toMatchSnapshot('new active');
  expect(captured(temp, normalise)).toMatchSnapshot('new temp');
  expect(captured(resumed, normalise)).toMatchSnapshot('resume');
  expect(captured(fresh, normalise)).toMatchSnapshot('resume fresh');
  expect(captured(forked, normalise)).toMatchSnapshot('fork');
  expect(captured(activeFork, normalise)).toMatchSnapshot('fork active');
  expect(captured(archived, normalise)).toMatchSnapshot('resume archived');
  expect(
    normalise([...resumeIo.errors, ...freshIo.errors, ...archivedIo.errors].join('')),
  ).toMatchSnapshot('notices');
  expect(normalise(errors.join(''))).toMatchSnapshot('errors');
});
