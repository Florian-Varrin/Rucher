import { createWorkspace, openCarnet, rulesVersion } from '@rucher/carnet';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { postToolUse, sessionStart, userPromptSubmit } from '../src/commands/hook.ts';
import { renderStatusView } from '../src/commands/status.ts';
import { CLI_VERSION, installedPlugin, isOlderVersion } from '../src/plugin.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

function pluginRoot(version: string, events: string[]): string {
  const root = tempDirectory('plugin-');
  mkdirSync(join(root, '.claude-plugin'));
  mkdirSync(join(root, 'hooks'));
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ version }));
  const hooks = Object.fromEntries(events.map((event) => [event, []]));
  writeFileSync(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks }));
  return root;
}

function session(pluginEnv: Record<string, string>) {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  const root = workspace.runDirectory;
  const env: Record<string, string> = {
    ...home,
    ...pluginEnv,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
  };
  const send = (hook: (stdin: string, io: ReturnType<typeof makeIo>) => number, extra = {}) => {
    const io = makeIo({ env });
    expect(hook(JSON.stringify({ session_id: SESSION, cwd: root, ...extra }), io)).toBe(0);
    return io;
  };
  const read = <T>(use: (carnet: ReturnType<typeof openCarnet>) => T): T => {
    const carnet = openCarnet({ cwd: root, env });
    try {
      return use(carnet);
    } finally {
      carnet.close();
    }
  };
  return { send, read, env, root };
}

test('versions compare as semver with prereleases before the release', () => {
  expect(isOlderVersion('0.2.0-beta.5', '0.2.0-beta.7')).toBe(true);
  expect(isOlderVersion('0.2.0-beta.10', '0.2.0-beta.7')).toBe(false);
  expect(isOlderVersion('0.2.0-beta.7', '0.2.0')).toBe(true);
  expect(isOlderVersion('0.2.0', '0.2.0-beta.7')).toBe(false);
  expect(isOlderVersion('0.1.9', '0.2.0')).toBe(true);
  expect(isOlderVersion('0.2.0', '0.2.0')).toBe(false);
});

test('hooks without a plugin root count as a current plugin', () => {
  expect(installedPlugin({})).toEqual({ version: null, endsTurns: true });
});

test('a plugin without a Stop hook never starts a turn it could not end', () => {
  const old = pluginRoot('0.0.1-beta.1', ['SessionStart', 'UserPromptSubmit', 'PostToolUse']);
  expect(installedPlugin({ CLAUDE_PLUGIN_ROOT: old })).toEqual({
    version: '0.0.1-beta.1',
    endsTurns: false,
  });
  const { send, read } = session({ CLAUDE_PLUGIN_ROOT: old });
  send(sessionStart, { source: 'startup' });
  send(userPromptSubmit, { prompt: 'work' });
  send(postToolUse, { tool_name: 'Bash', tool_input: { command: 'ls' } });
  expect(read((carnet) => carnet.turn.get(SESSION))).toBeNull();
});

test('a lagging plugin is recorded, told at SessionStart and shown in the pane', () => {
  const old = pluginRoot('0.0.1-beta.1', ['SessionStart', 'Stop']);
  const { send, read } = session({ CLAUDE_PLUGIN_ROOT: old });
  const start = send(sessionStart, { source: 'startup' });
  const notice = `rucher plugin 0.0.1-beta.1 is behind the CLI ${CLI_VERSION}`;
  expect(start.output.join('')).toContain(notice);
  const pane = read((carnet) => {
    expect(carnet.sessions.require(SESSION).pluginVersion).toBe('0.0.1-beta.1');
    return renderStatusView(carnet, makeIo({ columns: 200 }), { session: SESSION });
  });
  expect(pane.split('\n')[1]).toContain(notice);
});

test('a reloaded plugin clears the lag line at the next prompt', () => {
  const { send, read, env } = session({
    CLAUDE_PLUGIN_ROOT: pluginRoot('0.0.1-beta.1', ['SessionStart', 'Stop']),
  });
  send(sessionStart, { source: 'startup' });
  env.CLAUDE_PLUGIN_ROOT = pluginRoot(CLI_VERSION, ['SessionStart', 'UserPromptSubmit', 'Stop']);
  send(userPromptSubmit, { prompt: 'work' });
  const pane = read((carnet) => {
    expect(carnet.sessions.require(SESSION).pluginVersion).toBe(CLI_VERSION);
    return renderStatusView(carnet, makeIo({ columns: 200 }), { session: SESSION });
  });
  expect(pane).not.toContain('is behind the CLI');
});

test('a current plugin tracks turns and adds no warning', () => {
  const current = pluginRoot(CLI_VERSION, ['SessionStart', 'UserPromptSubmit', 'Stop']);
  const { send, read } = session({ CLAUDE_PLUGIN_ROOT: current });
  const start = send(sessionStart, { source: 'startup' });
  expect(start.output.join('')).not.toContain('is behind the CLI');
  send(userPromptSubmit, { prompt: 'work' });
  expect(read((carnet) => carnet.turn.get(SESSION))).toBe('working');
  const pane = read((carnet) =>
    renderStatusView(carnet, makeIo({ columns: 200 }), { session: SESSION }),
  );
  expect(pane).not.toContain('is behind the CLI');
});
