import { expect, test } from 'vite-plus/test';
import { buildLaunchPlan, claudeCode, claudeCodeLaunch, rucherServer } from '../src/index.ts';
import type { Workspace } from '../src/workspace/workspace.ts';

const workspace = { name: 'shop', runDirectory: '/runs/shop', repos: [] } as unknown as Workspace;
const session = { id: 'abc-123', name: 'shop-auth', promptVersion: 'abcdef012345' };
const systemAppend = { path: '/state/prompts/abc-123.md', version: '0123456789ab' };

function plan(overrides: Partial<Parameters<typeof buildLaunchPlan>[0]> = {}) {
  return buildLaunchPlan({
    mode: 'new',
    host: claudeCode,
    workspace,
    session,
    cwd: '/runs/shop',
    dirs: ['/repos/api'],
    systemAppend,
    ...overrides,
  });
}

test('a claude-code launch keeps the rucher plugin and gets no injected MCP server', () => {
  expect(plan()).toEqual({
    mode: 'new',
    host: 'claude-code',
    orchestration: 'main',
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
    rucherPlugin: 'load',
  });
});

test('a fork runs on its parent with the new name and the parent prompt version', () => {
  const fork = plan({ mode: 'fork', name: 'shop-alt', kind: 'temp', knownChildren: ['old'] });
  expect(fork).toMatchObject({
    parentId: 'abc-123',
    name: 'shop-alt',
    knownChildren: ['old'],
    env: {
      RUCHER_SESSION_ID: 'abc-123',
      RUCHER_PROMPT_VERSION: 'abcdef012345',
      RUCHER_SESSION_NAME: 'shop-alt',
      RUCHER_SESSION_KIND: 'temp',
    },
  });
  expect(fork.sessionId).toBeUndefined();
  expect(claudeCodeLaunch.command(fork).args.slice(0, 3)).toEqual([
    '--resume',
    'abc-123',
    '--fork-session',
  ]);
});

test('a server-run agent gets Carnet injected with its ids and never the rucher plugin', () => {
  const agent = plan({ mode: 'agent', host: rucherServer, agentId: 'agent-7' });
  expect(agent).toMatchObject({
    orchestration: 'server',
    agentId: 'agent-7',
    rucherPlugin: 'exclude',
    mcp: {
      carnet: {
        command: 'rucher',
        args: ['mcp'],
        env: { RUCHER_SESSION_ID: 'abc-123', RUCHER_AGENT_ID: 'agent-7', RUCHER_WS: 'shop' },
      },
    },
  });
  expect(() => plan({ mode: 'agent', host: rucherServer })).toThrowError(/agent id/);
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
    '-p',
  ]);
});
