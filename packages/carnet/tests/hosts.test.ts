import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type CarnetError,
  claudeCodeLaunch,
  claudeLiveSession,
  createWorkspace,
  DEFAULT_HOST,
  workspaceHosts,
  hookHost,
  hostById,
  launchHost,
  loadWorkspace,
} from '../src/index.ts';
import { tempDirectory } from './helpers.ts';
import type { Session } from '../src/sessions.ts';

test('a workspace renders for its hosts, claude-code when workspace.json has none, an older backends key still read', () => {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const workspace = createWorkspace('shop', { env });
  expect(workspaceHosts(workspace)).toEqual([DEFAULT_HOST]);
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(file, JSON.stringify({ name: 'shop', backends: { 'claude-code': {} } }));
  expect(workspaceHosts(loadWorkspace('shop', env))).toEqual(['claude-code']);
  expect(JSON.parse(readFileSync(file, 'utf8')).repos).toBeUndefined();
});

test('an unknown host is refused', () => {
  let code: string | undefined;
  try {
    hostById('nope');
  } catch (error) {
    code = (error as CarnetError).code;
  }
  expect(code).toBe('UNKNOWN_HOST');
  expect(hostById('claude-code').id).toBe('claude-code');
});

test('the Rucher server host has no hooks and no command-line launch', () => {
  const server = hostById('rucher');
  expect(server.orchestration).toBe('server');
  expect(server.renderRunDirectory({} as never)).toEqual({ written: [], removed: [] });
  expect(() => launchHost('rucher')).toThrowError(
    expect.objectContaining({ code: 'HOST_CANNOT_LAUNCH' }),
  );
  expect(() => hookHost('rucher')).toThrowError(
    expect.objectContaining({ code: 'HOST_WITHOUT_HOOKS' }),
  );
  expect(launchHost('claude-code')).toBe(claudeCodeLaunch);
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
