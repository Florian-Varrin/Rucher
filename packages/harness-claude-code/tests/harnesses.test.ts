import { type RucherError } from '@rucher/protocol';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  workspaceHarnesses,
  workspaceInterfaces,
  harnessHooks,
  interfaceById,
  harnessLaunch,
  loadWorkspace,
  renderRunDirectory,
} from '@rucher/core';
import { claudeCodeLaunch, claudeLiveSession } from '../src/index.ts';
import { tempDirectory } from './helpers.ts';
import type { Session } from '@rucher/core';

test('a workspace works with its harnesses, claude-code when workspace.json names none', () => {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const workspace = createWorkspace('shop', { env });
  expect(workspaceHarnesses(workspace)).toEqual(['claude-code']);
  expect(workspaceInterfaces(workspace).map((iface) => iface.id)).toEqual(['claude-code']);
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(file, JSON.stringify({ name: 'shop', harnesses: { 'claude-code': {} } }));
  expect(workspaceHarnesses(loadWorkspace('shop', env))).toEqual(['claude-code']);
  expect(JSON.parse(readFileSync(file, 'utf8')).repos).toBeUndefined();
});

test('the terminal launch turns Claude Code automatic memory off by default', () => {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const workspace = createWorkspace('shop', { env });
  renderRunDirectory(workspace, { env });
  const settings = JSON.parse(
    readFileSync(join(workspace.runDirectory, '.claude', 'settings.json'), 'utf8'),
  ) as { autoMemoryEnabled?: boolean };
  expect(settings.autoMemoryEnabled).toBe(false);
  mkdirSync(join(env.RUCHER_HOME, 'config'), { recursive: true });
  writeFileSync(
    join(env.RUCHER_HOME, 'config', 'config.json'),
    JSON.stringify({ context: { harnessMemory: true } }),
  );
  renderRunDirectory(loadWorkspace('shop', env), { env });
  const kept = JSON.parse(
    readFileSync(join(workspace.runDirectory, '.claude', 'settings.json'), 'utf8'),
  ) as { autoMemoryEnabled?: boolean };
  expect(kept.autoMemoryEnabled).toBeUndefined();
});

test('an unknown interface is refused', () => {
  let code: string | undefined;
  try {
    interfaceById('nope');
  } catch (error) {
    code = (error as RucherError).code;
  }
  expect(code).toBe('UNKNOWN_INTERFACE');
  expect(interfaceById('claude-code').id).toBe('claude-code');
});

test('the Rucher interface has no hooks and no command-line launch', () => {
  const server = interfaceById('rucher');
  expect(server.mode).toBe('server');
  expect(server.renderRunDirectory({} as never)).toEqual({ written: [], removed: [] });
  expect(() => harnessLaunch('rucher')).toThrowError(
    expect.objectContaining({ code: 'INTERFACE_CANNOT_LAUNCH' }),
  );
  expect(() => harnessHooks('rucher')).toThrowError(
    expect.objectContaining({ code: 'INTERFACE_WITHOUT_HOOKS' }),
  );
  expect(harnessLaunch('claude-code')).toBe(claudeCodeLaunch);
});

test('claude-code finds a conversation in any project directory, none before the first message', () => {
  const env = { CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const session = { id: 'abc-123', cwd: '/work/shop' } as Session;
  expect(claudeCodeLaunch.hasConversation(session, env)).toBe(false);
  const other = join(env.CLAUDE_CONFIG_DIR, 'projects', '-elsewhere');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'abc-123-other.jsonl'), '{}\n');
  expect(claudeCodeLaunch.hasConversation(session, env)).toBe(false);
  writeFileSync(join(other, 'abc-123.jsonl'), '{}\n');
  expect(claudeCodeLaunch.hasConversation(session, env)).toBe(true);
});

test('claude agents output tells a background session from an interactive one, and fails open', () => {
  const json = JSON.stringify([
    { id: '12b4ac0b', kind: 'background', sessionId: 'bg-session', state: 'blocked' },
    { pid: 42, kind: 'interactive', sessionId: 'open-session', status: 'busy' },
  ]);
  expect(claudeLiveSession(json, 'bg-session')).toEqual({ kind: 'background', id: '12b4ac0b' });
  expect(claudeLiveSession(json, 'open-session')).toEqual({ kind: 'interactive' });
  expect(claudeLiveSession(json, 'other')).toBeUndefined();
  expect(claudeLiveSession('not json', 'bg-session')).toBeUndefined();
  expect(claudeLiveSession('{}', 'bg-session')).toBeUndefined();
});
