import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import {
  CLAUDE_CODE_FLOOR,
  compareVersions,
  createTranslator,
  findClaudeCode,
  gaugeOf,
  minimumClaudeCode,
  permissionResult,
  sessionOptions,
} from '../src/sdk/index.ts';

function temp(): string {
  return mkdtempSync(join(tmpdir(), 'rucher-server-'));
}

test('the minimum Claude Code comes from the SDK manifest', () => {
  expect(compareVersions('2.1.337', '2.1.326')).toBe(1);
  expect(compareVersions('2.1.3', '2.1.3')).toBe(0);
  expect(compareVersions('2.0.99', '2.1.0')).toBe(-1);
  const entry = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk');
  const manifest = JSON.parse(readFileSync(join(dirname(entry), 'manifest.json'), 'utf8')) as {
    version: string;
  };
  expect(compareVersions(manifest.version, CLAUDE_CODE_FLOOR)).toBe(1);
  expect(minimumClaudeCode()).toBe(manifest.version);
});

test('Claude Code is RUCHER_CLAUDE_PATH, else the bundled binary, else claude on the PATH', () => {
  const version = () => '2.1.400 (Claude Code)\n';
  const bundled = () => '/sdk/claude';
  expect(
    findClaudeCode(
      { RUCHER_CLAUDE_PATH: '/opt/claude' },
      { minimum: '2.1.326', read: version, bundled },
    ),
  ).toEqual({
    path: '/opt/claude',
    version: '2.1.400',
    source: 'env',
    minimum: '2.1.326',
    warning: null,
  });
  expect(findClaudeCode({}, { minimum: '2.1.326', read: version, bundled })).toMatchObject({
    path: '/sdk/claude',
    source: 'bundled',
  });
  expect(
    findClaudeCode({ PATH: '' }, { minimum: '2.1.326', read: version, bundled: () => undefined }),
  ).toMatchObject({ path: 'claude', source: 'path' });
});

test('an older or unreadable Claude Code warns with the fix, a missing one refuses', () => {
  const env = { RUCHER_CLAUDE_PATH: '/opt/claude' };
  const old = findClaudeCode(env, { minimum: '2.1.345', read: () => '2.1.100 (Claude Code)' });
  expect(old).toMatchObject({ version: '2.1.100', source: 'env' });
  expect(old.warning).toBe(
    'Claude Code 2.1.100 at /opt/claude is older than 2.1.345, the version the Agent SDK expects: update the Claude Code at RUCHER_CLAUDE_PATH, or unset it to use the bundled one',
  );
  const bundled = findClaudeCode(
    {},
    { minimum: '2.1.345', read: () => '2.1.300', bundled: () => '/sdk/claude' },
  );
  expect(bundled.warning).toContain(': npm i -g @rucher/cli@latest');
  const unknown = findClaudeCode(
    { PATH: '' },
    { minimum: '2.1.345', read: () => 'claude', bundled: () => undefined },
  );
  expect(unknown).toMatchObject({ version: null, source: 'path' });
  expect(unknown.warning).toContain(
    'Claude Code of unknown version at claude is older than 2.1.345',
  );
  expect(() => findClaudeCode(env, { minimum: '2.1.326', read: () => undefined })).toThrow(
    expect.objectContaining({ code: 'CLAUDE_CODE_MISSING' }),
  );
});

test('a main runs in default mode with the guard, the compact hook, no subagents and no rucher plugin', async () => {
  const config = temp();
  const repo = temp();
  mkdirSync(join(repo, '.claude'), { recursive: true });
  writeFileSync(
    join(repo, '.claude', 'settings.local.json'),
    JSON.stringify({ enabledPlugins: { 'rucher@project': true } }),
  );
  writeFileSync(
    join(config, 'settings.json'),
    JSON.stringify({ enabledPlugins: { 'rucher@mkt': true, 'other@mkt': true } }),
  );
  const calls: unknown[] = [];
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: {
        CLAUDE_CONFIG_DIR: config,
        CLAUDECODE: '1',
        CLAUDE_PID: '42',
        RUCHER_SESSION_ID: 'launcher',
        CLAUDE_CODE_SESSION_ID: 'launcher',
        PATH: '/bin',
      },
      hooks: {
        preToolUse: (call) => {
          calls.push(call);
          if (call.tool === 'Write') return { decision: 'ask', reason: 'outside the workspace' };
          return call.tool === 'Edit' ? { decision: 'deny', reason: 'launch refused' } : undefined;
        },
        postToolUse: () => undefined,
        sessionStart: (_session, source) => (source === 'compact' ? 'digest' : undefined),
      },
    },
    {
      cwd: '/run',
      dirs: [repo],
      systemAppend: 'rules',
      env: { RUCHER_SESSION_ID: 's1' },
      mcp: { url: 'http://127.0.0.1:4100/mcp', token: 'secret' },
      access: 'main',
      roots: ['/run', repo],
      permissionMode: 'default',
    },
    { session: 's1', canUseTool: () => Promise.resolve({ behavior: 'allow' }) },
  );
  expect(options).toMatchObject({
    pathToClaudeCodeExecutable: '/opt/claude',
    permissionMode: 'default',
    settings: { enabledPlugins: { 'rucher@mkt': false, 'rucher@project': false } },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: 'rules' },
    mcpServers: {
      rucher: {
        type: 'http',
        url: 'http://127.0.0.1:4100/mcp',
        headers: { Authorization: 'Bearer secret' },
      },
    },
    disallowedTools: ['Agent', 'Task'],
    env: {
      RUCHER_SESSION_ID: 's1',
      PATH: '/bin',
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
    },
  });
  for (const name of ['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID']) {
    expect(options.env).not.toHaveProperty(name);
  }
  const signal = new AbortController().signal;
  const pre = options.hooks!.PreToolUse![0]!.hooks[0]!;
  const write = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {}, cwd: '/run' };
  expect(await pre(write as unknown as HookInput, 't1', { signal })).toMatchObject({
    hookSpecificOutput: {
      permissionDecision: 'ask',
      permissionDecisionReason: 'outside the workspace',
    },
  });
  expect(calls[0]).toMatchObject({ session: 's1', roots: ['/run', repo], access: 'main' });
  const edit = { ...write, tool_name: 'Edit' };
  expect(await pre(edit as unknown as HookInput, 't2', { signal })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'launch refused' },
  });
  const agent = { ...write, tool_name: 'Agent' };
  expect(await pre(agent as unknown as HookInput, 't3', { signal })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  });
  expect(calls).toHaveLength(2);
  const start = options.hooks!.SessionStart![0]!.hooks[0]!;
  const compact = { hook_event_name: 'SessionStart', source: 'compact' };
  expect(await start(compact as unknown as HookInput, undefined, { signal })).toMatchObject({
    hookSpecificOutput: { additionalContext: 'digest' },
  });
});

test('an agent runner gives its Carnet session and agent id to every hook', async () => {
  const seen: unknown[] = [];
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: { CLAUDE_CONFIG_DIR: temp() },
      hooks: {
        preToolUse: (call) => {
          seen.push(['pre', call.session, call.agent, call.access]);
          return undefined;
        },
        postToolUse: (session, agent) => {
          seen.push(['post', session, agent]);
          return 'agent 7 is done';
        },
        sessionStart: (session, source, agent) => {
          seen.push(['start', session, source, agent]);
          return undefined;
        },
      },
    },
    {
      cwd: '/wt/fix',
      dirs: [],
      systemAppend: 'contract',
      mcp: { url: 'http://127.0.0.1:4100/mcp', token: 'agent-token' },
      access: 'worktree',
      roots: ['/wt/fix'],
      permissionMode: 'default',
      agent: { session: 's1', id: 7 },
    },
    {
      session: 'conversation-of-the-agent',
      canUseTool: () => Promise.resolve({ behavior: 'allow' }),
    },
  );
  expect(options).toMatchObject({
    permissionMode: 'acceptEdits',
    disallowedTools: ['Agent', 'Task'],
    mcpServers: { rucher: { headers: { Authorization: 'Bearer agent-token' } } },
  });
  const signal = new AbortController().signal;
  const call = { tool_name: 'Edit', tool_input: {}, cwd: '/wt/fix', tool_use_id: 't1' };
  const pre = options.hooks!.PreToolUse![0]!.hooks[0]!;
  expect(
    await pre({ ...call, hook_event_name: 'PreToolUse' } as unknown as HookInput, 't1', { signal }),
  ).toEqual({});
  const post = options.hooks!.PostToolUse![0]!.hooks[0]!;
  expect(
    await post(
      { ...call, hook_event_name: 'PostToolUse', tool_response: 'ok' } as unknown as HookInput,
      't1',
      { signal },
    ),
  ).toEqual({
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'agent 7 is done' },
  });
  const start = options.hooks!.SessionStart![0]!.hooks[0]!;
  await start(
    { hook_event_name: 'SessionStart', source: 'compact' } as unknown as HookInput,
    undefined,
    {
      signal,
    },
  );
  expect(seen).toEqual([
    ['pre', 's1', 7, 'worktree'],
    ['post', 's1', 7],
    ['start', 's1', 'compact', 7],
  ]);
});

test('a main with nothing to add gets no PostToolUse output', async () => {
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: { CLAUDE_CONFIG_DIR: temp() },
      hooks: {
        preToolUse: () => undefined,
        postToolUse: (session, agent) =>
          agent === undefined && session === 's1' ? undefined : 'x',
        sessionStart: () => undefined,
      },
    },
    {
      cwd: '/run',
      dirs: [],
      systemAppend: '',
      mcp: { url: 'http://127.0.0.1:4100/mcp', token: 't' },
      access: 'main',
      roots: ['/run'],
      permissionMode: 'default',
    },
    { session: 's1', canUseTool: () => Promise.resolve({ behavior: 'allow' }) },
  );
  const post = options.hooks!.PostToolUse![0]!.hooks[0]!;
  const input = { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, cwd: '/run' };
  expect(
    await post(input as unknown as HookInput, 't1', { signal: new AbortController().signal }),
  ).toEqual({});
});

// Shapes recorded from the SDK's partial-message stream, trimmed to the fields read.
const recorded = [
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u1',
    event: { type: 'message_start', message: { id: 'msg_1' } },
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u1a',
    event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u1b',
    event: { type: 'content_block_stop', index: 0 },
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u2',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Po' } },
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u3',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ng' } },
  },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u4',
    message: {
      id: 'msg_1',
      content: [
        { type: 'thinking', thinking: 'A short answer.' },
        { type: 'text', text: 'Pong' },
      ],
    },
  },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u5',
    message: {
      id: 'msg_1',
      content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }],
    },
  },
  {
    type: 'assistant',
    parent_tool_use_id: 't9',
    uuid: 'u6',
    message: { id: 'msg_sub', content: [{ type: 'text', text: 'subagent' }] },
  },
  {
    type: 'user',
    parent_tool_use_id: null,
    uuid: 'u7',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.ts', is_error: false }],
    },
  },
  {
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'auto', pre_tokens: 1 },
  },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    total_cost_usd: 0.01,
    usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5 },
  },
];

test("a client's answers reach AskUserQuestion through the allowed input", () => {
  const input = { questions: [{ question: 'Which client?', header: 'Client', options: [] }] };
  expect(permissionResult(input, true, undefined, { 'Which client?': 'ioredis' })).toEqual({
    behavior: 'allow',
    updatedInput: { ...input, answers: { 'Which client?': 'ioredis' } },
  });
  expect(permissionResult(input, true)).toEqual({ behavior: 'allow' });
  expect(permissionResult(input, false, 'not now', { 'Which client?': 'ioredis' })).toEqual({
    behavior: 'deny',
    message: 'not now',
  });
});

test('the translator keys streamed text and its message by the API message id', () => {
  let clock = 1000;
  const translate = createTranslator(() => (clock += 700));
  const events = recorded.flatMap((message) => translate(message as never));
  expect(events).toEqual([
    { type: 'delta', messageId: 'msg_1', text: 'Po' },
    { type: 'delta', messageId: 'msg_1', text: 'ng' },
    { type: 'reasoning', messageId: 'msg_1', text: 'A short answer.', durationMs: 700 },
    { type: 'message', messageId: 'msg_1', role: 'assistant', text: 'Pong' },
    { type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' }, status: 'started' },
    { type: 'tool', id: 't1', name: 'Bash', input: null, status: 'done', output: 'a.ts' },
    { type: 'compacted', trigger: 'auto', preTokens: 1 },
    { type: 'usage', inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, costUsd: 0.01 },
    { type: 'turn-end', reason: 'done' },
  ]);
});

test('the init message names the model the runner runs', () => {
  const translate = createTranslator();
  expect(translate({ type: 'system', subtype: 'init', model: 'claude-opus-4-5' } as never)).toEqual(
    [{ type: 'run', model: 'claude-opus-4-5' }],
  );
});

test('the gauge reads the effective threshold, and none when auto-compaction is off', () => {
  const usage = { totalTokens: 250_000, rawMaxTokens: 400_000, isAutoCompactEnabled: true };
  expect(gaugeOf({ ...usage, autoCompactThreshold: 367_000 } as never)).toEqual({
    tokens: 250_000,
    compactAt: 367_000,
    window: 400_000,
    autoCompact: true,
  });
  expect(gaugeOf(usage as never)).toMatchObject({ compactAt: 400_000 });
  expect(gaugeOf({ ...usage, isAutoCompactEnabled: false } as never)).toEqual({
    tokens: 250_000,
    window: 400_000,
    autoCompact: false,
  });
});

test('a requested compaction threshold goes to the flag settings only when given', () => {
  const harness = {
    path: '/opt/claude',
    env: { CLAUDE_CONFIG_DIR: temp() },
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
    },
  };
  const opts = {
    cwd: '/run',
    dirs: [],
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:4100/mcp', token: 't' },
    access: 'main' as const,
    roots: ['/run'],
    permissionMode: 'default',
  };
  const runner = {
    session: 's1',
    canUseTool: () => Promise.resolve({ behavior: 'allow' as const }),
  };
  expect(sessionOptions(harness, opts, runner).settings).toEqual({ enabledPlugins: {} });
  expect(sessionOptions(harness, { ...opts, compactAt: 150_000 }, runner).settings).toEqual({
    enabledPlugins: {},
    autoCompactWindow: 150_000,
  });
});

function imports(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1] ?? '');
}

test('the main entry never reaches the Agent SDK, so hooks and rucher mcp never load it', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const seen = new Set<string>();
  const queue = [join(root, 'index.ts')];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of imports(file)) {
      expect(specifier, file).not.toContain('claude-agent-sdk');
      if (specifier.startsWith('.')) queue.push(join(file, '..', specifier));
    }
  }
  expect([...seen].some((file) => file.includes('/sdk/'))).toBe(false);
});
