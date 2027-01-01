import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { type RucherError } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import {
  buildLaunchPlan,
  createWorkspace,
  globalConfigPath,
  openWorkspaceCarnet,
  prepareFork,
  prepareNew,
  prepareResume,
  prepareServerNew,
  registerHarness,
} from '../src/index.ts';
import { claudeCode, claudeCodeLaunch } from '../../harness-claude-code/src/index.ts';
import type { Workspace } from '../src/workspace/workspace.ts';
import { tempDirectory } from './helpers.ts';

const workspace = { name: 'shop', runDirectory: '/runs/shop', repos: [] } as unknown as Workspace;
const session = { id: 'abc-123', name: 'shop-auth', promptVersion: 'abcdef012345' };
const systemAppend = { path: '/state/prompts/abc-123.md', version: '0123456789ab' };
const injection = {
  command: '/bin/node',
  args: ['/cli/dist/cli.mjs'],
  pluginDirectory: '/cli/plugin',
};
const MCP_CONFIG = JSON.stringify({
  mcpServers: { rucher: { command: '/bin/node', args: ['/cli/dist/cli.mjs', 'mcp'], env: {} } },
});

function plan(overrides: Partial<Parameters<typeof buildLaunchPlan>[0]> = {}) {
  return buildLaunchPlan({
    mode: 'new',
    iface: claudeCode,
    workspace,
    session,
    cwd: '/runs/shop',
    dirs: ['/repos/api'],
    systemAppend,
    injection,
    ...overrides,
  });
}

test('a claude-code launch injects the plugin and the rucher MCP server of this CLI', () => {
  expect(plan()).toEqual({
    mode: 'new',
    interface: 'claude-code',
    sessionMode: 'interactive',
    sessionId: 'abc-123',
    name: 'shop-auth',
    cwd: '/runs/shop',
    dirs: ['/repos/api'],
    systemAppend,
    env: {
      RUCHER_SESSION_ID: 'abc-123',
      RUCHER_PROMPT_VERSION: '0123456789ab',
      RUCHER_SESSION_NAME: 'shop-auth',
      RUCHER_WS: 'shop',
    },
    mcp: { rucher: { command: '/bin/node', args: ['/cli/dist/cli.mjs', 'mcp'], env: {} } },
    pluginDirectory: '/cli/plugin',
  });
});

test('a fork runs on its parent under its own id, with the parent prompt version', () => {
  const fork = plan({
    mode: 'fork',
    session: { id: 'fork-1', name: 'shop-alt', promptVersion: 'abcdef012345' },
    parentId: 'abc-123',
  });
  expect(fork).toMatchObject({
    sessionId: 'fork-1',
    parentId: 'abc-123',
    name: 'shop-alt',
    env: {
      RUCHER_SESSION_ID: 'fork-1',
      RUCHER_PROMPT_VERSION: 'abcdef012345',
      RUCHER_SESSION_NAME: 'shop-alt',
    },
  });
  expect(claudeCodeLaunch.command(fork).args.slice(0, 5)).toEqual([
    '--resume',
    'abc-123',
    '--fork-session',
    '--session-id',
    'fork-1',
  ]);
  expect(() => plan({ mode: 'fork' })).toThrowError(/parent/);
});

test('the claude command adds the model before the passthrough, only when one is set', () => {
  expect(claudeCodeLaunch.command(plan(), ['-p', 'hi'])).toEqual({
    command: 'claude',
    args: [
      '--session-id',
      'abc-123',
      '--name',
      'shop-auth',
      '--append-system-prompt-file',
      '/state/prompts/abc-123.md',
      '--add-dir',
      '/repos/api',
      '--plugin-dir',
      '/cli/plugin',
      '--mcp-config',
      MCP_CONFIG,
      '-p',
      'hi',
    ],
    env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' },
  });
  expect(claudeCodeLaunch.command(plan({ mode: 'resume', model: 'opus' }), ['-p']).args).toEqual([
    '--resume',
    'abc-123',
    '--name',
    'shop-auth',
    '--append-system-prompt-file',
    '/state/prompts/abc-123.md',
    '--add-dir',
    '/repos/api',
    '--model',
    'opus',
    '--plugin-dir',
    '/cli/plugin',
    '--mcp-config',
    MCP_CONFIG,
    '-p',
  ]);
});

test('a Claude session and a Grok session of a two-repo workspace get the same repo list', () => {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const api = tempDirectory('api-');
  const web = tempDirectory('web-');
  writeFileSync(join(api, 'AGENTS.md'), 'api\n');
  writeFileSync(join(web, 'CLAUDE.md'), 'web\n');
  const workspace = createWorkspace('shop', { env, repos: [api, web] });
  mkdirSync(join(env.RUCHER_HOME, 'config', 'rules'), { recursive: true });
  writeFileSync(join(env.RUCHER_HOME, 'config', 'rules', 'plan.md'), 'Plan first\n');
  registerHarness({
    id: 'grok-build',
    displayName: 'Grok Build',
    toolCall: () => ({ action: 'other' }),
    temporaryRoots: () => [tempDirectory('grok-')],
    nativeInstructionFiles: ['AGENTS.md', 'CLAUDE.md'],
    appendsRepoContext: true,
    hookContextLimit: 1,
  });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const claude = prepareServerNew(carnet, {
    kind: 'active',
    name: 'claude-main',
    harness: 'claude-code',
    env,
  });
  const grok = prepareServerNew(carnet, {
    kind: 'active',
    name: 'grok-main',
    harness: 'grok-build',
    env,
  });
  const listed = [
    `- ${workspace.repos[0]!.name}: ${join(api, 'AGENTS.md')}`,
    `- ${workspace.repos[1]!.name}: ${join(web, 'CLAUDE.md')}`,
  ];
  for (const line of listed) {
    expect(claude.systemAppend).toContain(line);
    expect(grok.systemAppend).toContain(line);
  }
  expect(claude.systemAppend).toContain('Plan first');
  expect(grok.systemAppend).toContain('Plan first');
});

function shop() {
  const env = {
    RUCHER_HOME: tempDirectory('home-'),
    CLAUDE_CONFIG_DIR: tempDirectory('claude-'),
  };
  const api = tempDirectory('api-');
  const workspace = createWorkspace('shop', { env, repos: [api] });
  return { env, api, workspace, carnet: openWorkspaceCarnet(workspace, { env }) };
}

function turnClaudeOff(env: NodeJS.ProcessEnv): void {
  const path = globalConfigPath(rucherPaths(env).config);
  mkdirSync(rucherPaths(env).config, { recursive: true });
  writeFileSync(path, JSON.stringify({ harness: { 'claude-code': { enabled: false } } }));
}

function writeConversation(env: NodeJS.ProcessEnv, cwd: string, id: string): void {
  const project = join(env.CLAUDE_CONFIG_DIR ?? '', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${id}.jsonl`), '{}\n');
}

function refused(run: () => unknown): RucherError {
  try {
    run();
  } catch (error) {
    return error as RucherError;
  }
  throw new Error('expected a refusal');
}

test('prepareNew refuses a terminal session when Claude Code is off, and writes no row', () => {
  const { env, api, carnet } = shop();
  turnClaudeOff(env);
  const error = refused(() =>
    prepareNew(carnet, {
      kind: 'active',
      name: 'shop-auth',
      repoCwd: api,
      env,
      injection,
    }),
  );
  expect(error.code).toBe('HARNESS_UNAVAILABLE');
  expect(error.message).toMatch(/claude-code is off in Harnesses/);
  expect(carnet.sessions.list()).toHaveLength(0);
});

test('prepareResume refuses when Claude Code is off', () => {
  const { env, api, carnet } = shop();
  const plan = prepareNew(carnet, {
    kind: 'active',
    name: 'shop-auth',
    repoCwd: api,
    env,
    injection,
  });
  turnClaudeOff(env);
  const session = carnet.sessions.require(plan.sessionId);
  const error = refused(() => prepareResume(carnet, session, env, { injection }));
  expect(error.code).toBe('HARNESS_UNAVAILABLE');
  expect(error.message).toMatch(/claude-code is off in Harnesses/);
  expect(carnet.sessions.require(plan.sessionId).id).toBe(plan.sessionId);
});

test('prepareFork refuses when Claude Code is off, and writes no row', () => {
  const { env, api, workspace, carnet } = shop();
  const plan = prepareNew(carnet, {
    kind: 'active',
    name: 'shop-auth',
    repoCwd: api,
    env,
    injection,
  });
  writeConversation(env, workspace.runDirectory, plan.sessionId);
  turnClaudeOff(env);
  const parent = carnet.sessions.require(plan.sessionId);
  const error = refused(() => prepareFork(carnet, parent, { env, injection, name: 'shop-alt' }));
  expect(error.code).toBe('HARNESS_UNAVAILABLE');
  expect(error.message).toMatch(/claude-code is off in Harnesses/);
  expect(carnet.sessions.list()).toHaveLength(1);
});
