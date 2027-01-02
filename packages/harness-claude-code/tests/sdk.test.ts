import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { commandChannel } from '@rucher/core';
import type { StartOpts } from '@rucher/protocol';
import type {
  HookInput,
  SDKRateLimitEvent,
  SDKRateLimitInfo,
  SDKResultSuccess,
} from '@anthropic-ai/claude-agent-sdk';
import {
  BLOCKED_TOOLS,
  CLAUDE_CODE_FLOOR,
  compareVersions,
  createTranslator,
  findClaudeCode,
  gaugeOf,
  minimumClaudeCode,
  permissionResult,
  sandboxAvailable,
  sessionGrants,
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
          return call.tool === 'Edit' ? { decision: 'deny', reason: 'launch refused' } : undefined;
        },
        postToolUse: () => undefined,
        sessionStart: (_session, source) => (source === 'compact' ? 'digest' : undefined),
        stop: () => undefined,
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
    disallowedTools: BLOCKED_TOOLS,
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
  expect(await pre(write as unknown as HookInput, 't1', { signal })).toEqual({});
  expect(calls[0]).toMatchObject({
    session: 's1',
    roots: ['/run', repo],
    access: 'main',
    fenced: false,
  });
  expect(options).not.toHaveProperty('sandbox');
  expect(options.settings).toMatchObject({ permissions: { allow: ['mcp__rucher'] } });
  const edit = { ...write, tool_name: 'Edit' };
  expect(await pre(edit as unknown as HookInput, 't2', { signal })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'launch refused' },
  });
  for (const tool of BLOCKED_TOOLS) {
    const blocked = { ...write, tool_name: tool };
    expect(await pre(blocked as unknown as HookInput, 't3', { signal })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
  }
  expect(calls).toHaveLength(2);
  const start = options.hooks!.SessionStart![0]!.hooks[0]!;
  const compact = { hook_event_name: 'SessionStart', source: 'compact' };
  expect(await start(compact as unknown as HookInput, undefined, { signal })).toMatchObject({
    hookSpecificOutput: { additionalContext: 'digest' },
  });
  const subagent = { ...compact, agent_id: 'a1', agent_type: 'Explore' };
  expect(await start(subagent as unknown as HookInput, undefined, { signal })).toEqual({});
});

const NO_HOOKS = {
  preToolUse: () => undefined,
  postToolUse: () => undefined,
  sessionStart: () => undefined,
  stop: () => undefined,
};

function startOpts(over: Partial<StartOpts>): StartOpts {
  return {
    cwd: '/wt/fix',
    dirs: [],
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:4100/mcp', token: 't' },
    access: 'isolated',
    roots: ['/wt/fix', '/reports/fix.md'],
    permissionMode: 'default',
    ...over,
  };
}

const runner = { session: 's1', canUseTool: () => Promise.resolve({ behavior: 'allow' as const }) };

test('the profile picks the mode, auto asks when the check is unavailable, bypass is refused', () => {
  const harness = { path: '/c', env: { CLAUDE_CONFIG_DIR: temp() }, hooks: NO_HOOKS };
  expect(sessionOptions(harness, startOpts({ permissionMode: 'default' }), runner)).toMatchObject({
    permissionMode: 'default',
  });
  const auto = sessionOptions(harness, startOpts({ permissionMode: 'auto' }), runner);
  expect(auto).toMatchObject({ permissionMode: 'auto', askWhenAutoModeCannotCheck: true });
  for (const mode of ['bypassPermissions', 'dontAsk', 'nonsense']) {
    expect(() => sessionOptions(harness, startOpts({ permissionMode: mode }), runner)).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID' }),
    );
  }
});

test('thinking is asked as a summary through the flag settings', () => {
  const harness = { path: '/c', env: { CLAUDE_CONFIG_DIR: temp() }, hooks: NO_HOOKS };
  expect(sessionOptions(harness, startOpts({}), runner).settings).toMatchObject({
    showThinkingSummaries: true,
    autoContinueAtUsageLimit: false,
  });
  expect(sessionOptions(harness, startOpts({}), runner)).not.toHaveProperty('thinking');
});

test('automatic memory is off unless harnessMemory is on', () => {
  const harness = { path: '/c', env: { CLAUDE_CONFIG_DIR: temp() }, hooks: NO_HOOKS };
  expect(sessionOptions(harness, startOpts({}), runner).settings).toMatchObject({
    autoMemoryEnabled: false,
  });
  expect(
    sessionOptions(harness, startOpts({ harnessMemory: true }), runner).settings,
  ).not.toHaveProperty('autoMemoryEnabled');
});

test('prompt suggestions are asked only on request, and come as their event', () => {
  const harness = { path: '/c', env: { CLAUDE_CONFIG_DIR: temp() }, hooks: NO_HOOKS };
  expect(sessionOptions(harness, startOpts({}), runner)).not.toHaveProperty('promptSuggestions');
  expect(sessionOptions(harness, startOpts({ suggest: true }), runner)).toMatchObject({
    promptSuggestions: true,
  });
  const translate = createTranslator();
  expect(
    translate({
      type: 'prompt_suggestion',
      suggestion: 'Run the tests',
      uuid: randomUUID(),
      session_id: 's1',
    }),
  ).toEqual([{ type: 'suggestion', text: 'Run the tests' }]);
});

test('an agent edits its own roots without an ask, and its shell is sandboxed when it can be', async () => {
  const dir = temp();
  const file = join(temp(), 'report.md');
  const calls: unknown[] = [];
  const harness = {
    path: '/c',
    env: { CLAUDE_CONFIG_DIR: temp() },
    hooks: { ...NO_HOOKS, preToolUse: (call: unknown) => (calls.push(call), undefined) },
  };
  const agent = { session: 's1', id: 7 };
  const fenced = sessionOptions(
    { ...harness, writeFence: true },
    startOpts({ cwd: dir, roots: [dir, file], agent }),
    runner,
  );
  expect(fenced.settings).toMatchObject({
    permissions: { allow: ['mcp__rucher', `Edit(/${dir}/**)`, `Edit(/${file})`] },
  });
  expect(fenced.sandbox).toEqual({
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    filesystem: { allowWrite: [dir, file], denyRead: [expect.stringContaining('keys.json')] },
  });
  const withRepo = sessionOptions(
    { ...harness, writeFence: true },
    { ...startOpts({ cwd: dir, roots: [dir, file], agent }), dirs: ['/repo'] },
    runner,
  );
  expect(withRepo.sandbox?.filesystem).toEqual({
    allowWrite: [dir, file],
    denyRead: [expect.stringContaining('keys.json')],
    denyWrite: ['/repo'],
  });
  const pre = fenced.hooks!.PreToolUse![0]!.hooks[0]!;
  const input = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {}, cwd: dir };
  await pre(input as unknown as HookInput, 't', { signal: new AbortController().signal });
  expect(calls[0]).toMatchObject({ fenced: true });
  const readOnly = sessionOptions(
    { ...harness, writeFence: true },
    startOpts({ access: 'read-only', cwd: '/run', roots: ['/run/reports/fix.md'], agent }),
    runner,
  );
  expect(readOnly).not.toHaveProperty('sandbox');
  const sandboxFolder = sessionOptions(
    { ...harness, writeFence: true },
    startOpts({ access: 'read-only', cwd: '/sbx', roots: ['/sbx', '/run/reports/fix.md'], agent }),
    runner,
  );
  expect(sandboxFolder.sandbox).toMatchObject({ filesystem: { allowWrite: expect.any(Array) } });
  const unfenced = sessionOptions(harness, startOpts({ cwd: dir, roots: [dir], agent }), runner);
  expect(unfenced).not.toHaveProperty('sandbox');
  expect(unfenced.settings).toMatchObject({
    permissions: { allow: ['mcp__rucher', `Edit(/${dir}/**)`] },
  });
});

test('the sandbox needs bwrap, socat and a usable user namespace on Linux', () => {
  const ok = () => ({ status: 0 });
  expect(sandboxAvailable('linux', ok)).toBe(true);
  expect(sandboxAvailable('linux', (command) => ({ status: command === 'socat' ? 1 : 0 }))).toBe(
    false,
  );
  expect(sandboxAvailable('linux', (command) => ({ status: command === 'unshare' ? 1 : 0 }))).toBe(
    false,
  );
  expect(sandboxAvailable('darwin', () => ({ status: 1 }))).toBe(true);
  expect(sandboxAvailable('win32', ok)).toBe(false);
});

test('an agent runner gives its Carnet session and agent id to every hook', async () => {
  const seen: unknown[] = [];
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: { CLAUDE_CONFIG_DIR: temp() },
      hooks: {
        preToolUse: (call) => {
          seen.push(['pre', call.session, call.agent, call.access, call.fenced]);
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
        stop: (session, agent) => {
          seen.push(['stop', session, agent]);
          return agent === undefined ? undefined : 'call agent_done';
        },
      },
    },
    {
      cwd: '/wt/fix',
      dirs: [],
      systemAppend: 'contract',
      mcp: { url: 'http://127.0.0.1:4100/mcp', token: 'agent-token' },
      access: 'isolated',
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
    permissionMode: 'default',
    disallowedTools: BLOCKED_TOOLS,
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
    ['pre', 's1', 7, 'isolated', false],
    ['post', 's1', 7],
    ['start', 's1', 'compact', 7],
  ]);
  const stop = options.hooks!.Stop![0]!.hooks[0]!;
  const stopInput = (active: boolean) =>
    ({ hook_event_name: 'Stop', stop_hook_active: active }) as unknown as HookInput;
  expect(await stop(stopInput(false), undefined, { signal })).toEqual({
    decision: 'block',
    reason: 'call agent_done',
  });
  expect(await stop(stopInput(true), undefined, { signal })).toEqual({});
  expect(seen).toContainEqual(['stop', 's1', 7]);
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
        stop: () => undefined,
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
    uuid: 'b1',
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
  const suggestions = [
    {
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
      behavior: 'allow',
      destination: 'localSettings',
    },
    { type: 'addDirectories', directories: ['/x'], destination: 'session' },
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    {
      type: 'removeRules',
      rules: [{ toolName: 'Bash' }],
      behavior: 'deny',
      destination: 'userSettings',
    },
  ] as never;
  expect(permissionResult(input, true, undefined, undefined, suggestions)).toEqual({
    behavior: 'allow',
    updatedPermissions: [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
        behavior: 'allow',
        destination: 'session',
      },
      { type: 'addDirectories', directories: ['/x'], destination: 'session' },
    ],
  });
  expect(permissionResult(input, false, 'no', undefined, suggestions)).toEqual({
    behavior: 'deny',
    message: 'no',
  });
  const replace = [
    {
      type: 'replaceRules',
      rules: [{ toolName: 'Bash', ruleContent: 'ls' }],
      behavior: 'allow',
      destination: 'userSettings',
    },
  ] as never;
  expect(permissionResult(input, true, undefined, undefined, replace)).toEqual({
    behavior: 'allow',
    updatedPermissions: [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'ls' }],
        behavior: 'allow',
        destination: 'session',
      },
    ],
  });
  expect(sessionGrants('Bash', { suggestions, toolUseID: 't' })).toEqual([
    'Bash(npm test:*)',
    'directory /x',
  ]);
  expect(
    sessionGrants('Bash', { suggestions, suppressAlwaysAllowRule: true, toolUseID: 't' }),
  ).toBeUndefined();
  expect(
    sessionGrants('Bash', { suggestions, autoModeUnchecked: true, toolUseID: 't' }),
  ).toBeUndefined();
  expect(sessionGrants('Bash', { suggestions: [], toolUseID: 't' })).toBeUndefined();
  expect(sessionGrants('AskUserQuestion', { suggestions, toolUseID: 't' })).toBeUndefined();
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
    { type: 'progress', doing: 'thinking' },
    { type: 'progress', doing: null },
    { type: 'delta', messageId: 'msg_1', text: 'Po' },
    { type: 'delta', messageId: 'msg_1', text: 'ng' },
    { type: 'reasoning', messageId: 'msg_1', text: 'A short answer.', durationMs: 700 },
    { type: 'message', messageId: 'msg_1', role: 'assistant', text: 'Pong' },
    {
      type: 'tool',
      id: 't1',
      name: 'Bash',
      line: 'runs `ls`',
      category: 'run',
      target: 'ls',
      act: { text: 'ran a command', now: 'running a command', many: 'ran {n} commands' },
      args: 'ls',
      raw: { command: 'ls' },
      status: 'started',
    },
    {
      type: 'tool',
      id: 't1',
      name: 'Bash',
      line: 'runs `ls`',
      category: 'run',
      target: 'ls',
      act: { text: 'ran a command', now: 'running a command', many: 'ran {n} commands' },
      args: 'ls',
      raw: null,
      status: 'done',
      output: 'a.ts',
    },
    { type: 'compacted', id: 'b1', trigger: 'auto', preTokens: 1 },
    { type: 'usage', inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, costUsd: 0.01 },
    { type: 'turn-end', reason: 'done' },
  ]);
});

const streamed = (event: object, parent: string | null = null) =>
  ({ type: 'stream_event', parent_tool_use_id: parent, uuid: 'u', event }) as never;
const opens = (block: object, parent: string | null = null) =>
  streamed({ type: 'content_block_start', index: 0, content_block: block }, parent);
const closes = (parent: string | null = null) =>
  streamed({ type: 'content_block_stop', index: 0 }, parent);

test('the translator says when a thought, a text or a call begins and ends', () => {
  const translate = createTranslator();
  const block = (content: object) => [...translate(opens(content)), ...translate(closes())];
  const around = (doing: string, category?: string) => [
    { type: 'progress', doing, ...(category ? { category } : {}) },
    { type: 'progress', doing: null },
  ];
  expect(block({ type: 'thinking', thinking: '' })).toEqual(around('thinking'));
  expect(block({ type: 'redacted_thinking', data: 'x' })).toEqual(around('thinking'));
  expect(block({ type: 'text', text: '' })).toEqual(around('writing'));
  expect(block({ type: 'tool_use', id: 't1', name: 'Edit', input: {} })).toEqual(
    around('call', 'edit'),
  );
  expect(block({ type: 'tool_use', id: 't2', name: 'mcp__db__query', input: {} })).toEqual(
    around('call', 'other'),
  );
  expect(block({ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} })).toEqual([]);
});

test('a subagent block is left out, and a retried call ends the block it cut', () => {
  const translate = createTranslator();
  const starts = streamed({ type: 'message_start', message: { id: 'msg_1' } });
  expect(translate(opens({ type: 'text', text: '' }, 't9'))).toEqual([]);
  expect(translate(starts)).toEqual([]);
  translate(opens({ type: 'text', text: '' }));
  expect(translate(closes('t9'))).toEqual([]);
  expect(translate(starts)).toEqual([{ type: 'progress', doing: null }]);
  expect(translate(closes())).toEqual([]);
  translate(opens({ type: 'thinking', thinking: '' }));
  const retry = { type: 'system', subtype: 'api_retry', retry_delay_ms: 1000 } as never;
  expect(translate(retry)).toEqual([{ type: 'progress', doing: null }]);
  expect(translate(retry)).toEqual([]);
});

test('the init message names the model the runner runs', () => {
  const translate = createTranslator();
  expect(
    translate({
      type: 'system',
      subtype: 'init',
      model: 'claude-opus-4-5',
      permissionMode: 'auto',
    } as never),
  ).toEqual([{ type: 'run', model: 'claude-opus-4-5', permissionMode: 'auto' }]);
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
      stop: () => undefined,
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
  expect(sessionOptions(harness, opts, runner).settings).not.toHaveProperty('autoCompactWindow');
  expect(sessionOptions(harness, { ...opts, compactAt: 150_000 }, runner).settings).toMatchObject({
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

test('a compaction starts, then ends well or with its error, and its boundary gives both counts', () => {
  const translate = createTranslator();
  const system = (message: object) => translate({ type: 'system', ...message } as never);
  const status = (message: object) => system({ subtype: 'status', ...message });
  expect(status({ status: 'compacting' })).toEqual([{ type: 'compacting', active: true }]);
  expect(status({ status: 'requesting' })).toEqual([]);
  expect(status({ status: null })).toEqual([]);
  expect(status({ status: null, compact_result: 'success' })).toEqual([
    { type: 'compacting', active: false },
  ]);
  expect(status({ status: null, compact_result: 'failed', compact_error: 'too short' })).toEqual([
    { type: 'compacting', active: false, error: 'too short' },
  ]);
  expect(status({ status: null, compact_result: 'failed' })).toEqual([
    { type: 'compacting', active: false, error: 'no reason given' },
  ]);
  expect(
    system({
      subtype: 'compact_boundary',
      uuid: 'b2',
      compact_metadata: { trigger: 'manual', pre_tokens: 180_000, post_tokens: 25_000 },
    }),
  ).toEqual([
    { type: 'compacted', id: 'b2', trigger: 'manual', preTokens: 180_000, postTokens: 25_000 },
  ]);
});

test("PreCompact gives an agent's brief unless a subagent or a focus already has it", async () => {
  const asked: unknown[] = [];
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: {},
      hooks: {
        ...NO_HOOKS,
        preCompact: (session, agent) => {
          asked.push([session, agent]);
          return agent === undefined ? undefined : 'Keep the files you changed.';
        },
      },
    },
    startOpts({ agent: { session: 's1', id: 7 } }),
    runner,
  );
  const fire = (input: object) =>
    options.hooks!.PreCompact![0]!.hooks[0]!(
      {
        hook_event_name: 'PreCompact',
        trigger: 'auto',
        custom_instructions: null,
        ...input,
      } as never,
      undefined,
      {} as never,
    );
  expect(await fire({})).toEqual({ systemMessage: 'Keep the files you changed.' });
  expect(await fire({ agent_id: 'sub' })).toEqual({});
  expect(await fire({ custom_instructions: 'keep the shop name' })).toEqual({});
  expect(asked).toEqual([['s1', 7]]);
  const main = sessionOptions(
    {
      path: '/opt/claude',
      env: {},
      hooks: {
        ...NO_HOOKS,
        preCompact: (session, agent) => {
          asked.push([session, agent]);
          return agent === undefined ? undefined : 'Keep the files you changed.';
        },
      },
    },
    startOpts({ access: 'main' }),
    runner,
  );
  expect(
    await main.hooks!.PreCompact![0]!.hooks[0]!(
      {
        hook_event_name: 'PreCompact',
        trigger: 'manual',
        custom_instructions: null,
      } as never,
      undefined,
      {} as never,
    ),
  ).toEqual({});
  expect(asked).toEqual([
    ['s1', 7],
    ['s1', undefined],
  ]);
});

test("the hooks report the conversation's effort, not a subagent's", async () => {
  const efforts: string[] = [];
  const options = sessionOptions(
    {
      path: '/opt/claude',
      env: {},
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    },
    startOpts({}),
    { ...runner, onEffort: (level) => efforts.push(level) },
  );
  const fire = async (event: 'PreToolUse' | 'Stop', input: object) => {
    const hook = options.hooks![event]![0]!.hooks[0]!;
    await hook({ hook_event_name: event, ...input } as never, undefined, {} as never);
  };
  await fire('PreToolUse', { tool_name: 'Read', tool_input: {}, effort: { level: 'high' } });
  await fire('PreToolUse', { tool_name: 'Read', agent_id: 'sub', effort: { level: 'low' } });
  await fire('Stop', { stop_hook_active: true, effort: { level: 'medium' } });
  await fire('Stop', {});
  expect(efforts).toEqual(['high', 'medium']);
});

test("a turn's usage says what its first and last calls read, not their sum", () => {
  const translate = createTranslator();
  const call = (id: string, read: number) =>
    translate({
      type: 'assistant',
      parent_tool_use_id: null,
      uuid: id,
      message: {
        id,
        content: [],
        usage: { input_tokens: 1, cache_read_input_tokens: read, output_tokens: 1 },
      },
    } as never);
  const result = () =>
    translate({
      type: 'result',
      subtype: 'success',
      is_error: false,
      total_cost_usd: 0,
      usage: { input_tokens: 2, output_tokens: 2, cache_read_input_tokens: 87_000 },
    } as never)[0];
  call('a', 20_000);
  call('b', 67_000);
  expect(result()).toMatchObject({ firstContextTokens: 20_001, lastContextTokens: 67_001 });
  expect(result()).not.toHaveProperty('firstContextTokens');
});

test.each([
  [{ subtype: 'success', is_error: true, result: 'API Error: 529 Overloaded' }, '529 Overloaded'],
  [
    { subtype: 'error_max_turns', is_error: true, errors: ['too many', 'turns'] },
    'too many; turns',
  ],
])('a turn that failed says why before it ends', (result, why) => {
  const events = createTranslator()({
    type: 'result',
    ...result,
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as never);
  expect(events.slice(1)).toEqual([
    { type: 'error', message: expect.stringContaining(why) },
    { type: 'turn-end', reason: 'failed' },
  ]);
});

const NOW = Date.parse('2027-03-02T12:00:00.000Z');
const HOUR = 3_600_000;

function limitEvent(info: SDKRateLimitInfo): SDKRateLimitEvent {
  return { type: 'rate_limit_event', rate_limit_info: info, uuid: randomUUID(), session_id: 's' };
}

function refusal(extra: Partial<SDKResultSuccess> = {}): SDKResultSuccess {
  return {
    type: 'result',
    subtype: 'success',
    is_error: true,
    api_error_status: 429,
    result: "You've hit your limit",
    usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 },
    total_cost_usd: 0,
    ...extra,
  } as SDKResultSuccess;
}

const tokens = (info: SDKRateLimitInfo | undefined, result = refusal()) => {
  const translate = createTranslator(() => NOW);
  if (info) expect(translate(limitEvent(info))).toEqual([]);
  return translate(result).find((event) => event.type === 'out-of-tokens');
};

test('a rejected limit that fails the turn is out of tokens, with its time and model', () => {
  const resetsAt = (NOW + 2 * HOUR) / 1000;
  const until = new Date(NOW + 2 * HOUR).toISOString();
  expect(tokens({ status: 'rejected', rateLimitType: 'seven_day', resetsAt })).toEqual({
    type: 'out-of-tokens',
    until,
  });
  expect(tokens({ status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt })).toEqual({
    type: 'out-of-tokens',
    until,
    models: ['opus'],
  });
  // Milliseconds are read too; a time that makes no sense is unknown.
  expect(tokens({ status: 'rejected', resetsAt: NOW + 2 * HOUR })).toEqual({
    type: 'out-of-tokens',
    until,
  });
  for (const odd of [1, NOW / 1000 - 60, NOW * 10]) {
    expect(tokens({ status: 'rejected', resetsAt: odd })).toEqual({ type: 'out-of-tokens' });
  }
  expect(tokens({ status: 'rejected' })).toEqual({ type: 'out-of-tokens' });
});

test('neither a warning, paid extra usage nor another failure is out of tokens', () => {
  expect(tokens({ status: 'allowed_warning' })).toBeUndefined();
  expect(tokens({ status: 'rejected', isUsingOverage: true })).toBeUndefined();
  expect(tokens({ status: 'rejected', overageStatus: 'allowed' })).toBeUndefined();
  expect(tokens({ status: 'rejected', overageStatus: 'rejected' })).toBeDefined();
  // A turn that went well, or failed for something else.
  expect(tokens({ status: 'rejected' }, refusal({ is_error: false }))).toBeUndefined();
  expect(tokens({ status: 'rejected' }, refusal({ api_error_status: 500 }))).toBeUndefined();
  // A refusal with no limit told is a passing one.
  expect(tokens(undefined)).toBeUndefined();
});

test('a message Claude Code writes itself, such as a refusal, is marked as such', () => {
  const said = (extra: object) =>
    createTranslator()({
      type: 'assistant',
      message: {
        id: 'm',
        model: 'claude-opus',
        content: [{ type: 'text', text: "You've hit your limit" }],
      },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: 's',
      ...extra,
    } as never).find((event) => event.type === 'message');
  expect(said({ error: 'rate_limit' })).toMatchObject({ synthetic: true });
  expect(said({})).not.toHaveProperty('synthetic');
});

const calling = (command: string, tool: string) => ({
  hook_event_name: 'PreToolUse',
  tool_name: tool,
  tool_input: { command, description: 'Run the tests' },
  cwd: '/wt/fix',
});

async function judged(options: ReturnType<typeof sessionOptions>, command: string, tool = 'Bash') {
  const pre = options.hooks!.PreToolUse![0]!.hooks[0]!;
  const { signal } = new AbortController();
  return (await pre(calling(command, tool) as unknown as HookInput, 't', { signal })) as {
    hookSpecificOutput?: { updatedInput?: unknown; permissionDecision?: string };
  };
}

test('its rules judge the command under rucher run, never the wrapper', async () => {
  const noted: unknown[] = [];
  const hooks = {
    ...NO_HOOKS,
    preToolUse: ({ input }: { input: unknown }) =>
      JSON.stringify(input).includes('git push')
        ? { decision: 'deny' as const, reason: 'no push' }
        : undefined,
  };
  const env = { CLAUDE_CONFIG_DIR: temp() };
  const inactive = sessionOptions({ path: '/c', env, hooks }, startOpts({}), runner);
  // It gives no decision, so the rules still apply.
  expect(await judged(inactive, 'cd /x && rucher run -- pnpm test > out')).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { command: 'cd /x && pnpm test > out', description: 'Run the tests' },
    },
  });
  expect(await judged(inactive, 'pnpm test')).toEqual({});
  expect(inactive.env).not.toHaveProperty('CLAUDE_CODE_SHELL_PREFIX');

  const agent = { session: 's1', id: 7 };
  const active = sessionOptions(
    {
      path: '/c',
      env,
      hooks: { ...hooks, commandNoted: (...given: unknown[]) => noted.push(given) },
    },
    startOpts({ agent }),
    runner,
  );
  expect(await judged(active, 'rucher run -- pnpm test')).toMatchObject({
    hookSpecificOutput: {
      updatedInput: { command: 'pnpm test', run_in_background: true, timeout: 7_200_000 },
    },
  });
  expect(await judged(active, 'rucher run -- pnpm test && git push')).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  });
  expect(await judged(active, 'pnpm build')).toEqual({});
  const refused = { hookSpecificOutput: { permissionDecision: 'deny' } };
  expect(await judged(active, 'rucher run -- ! git pull')).toMatchObject(refused);
  expect(await judged(active, 'rucher run -- pnpm test', 'Monitor')).toMatchObject(refused);
  expect(await judged(active, 'tail -f log', 'Monitor')).toEqual({});
  expect(noted).toEqual([['s1', 7, 'pnpm test']]);
});

test('its commands start through a file that only lets a noted one reserve', () => {
  const directory = temp();
  const notes = join(directory, 'notes');
  mkdirSync(notes);
  // Says how it was called, then does as `rucher run` does.
  const rucher = join(directory, "it's rucher");
  writeFileSync(rucher, '#!/bin/sh\necho "$1 $2 $3"\nshift 3\nexec "$@"\n');
  chmodSync(rucher, 0o755);
  const commands = commandChannel(directory, [rucher]);
  const start = (env: Record<string, string>) =>
    sessionOptions(
      {
        path: '/c',
        env: { CLAUDE_CONFIG_DIR: temp(), PATH: process.env.PATH, SHELL: '/bin/bash', ...env },
        hooks: NO_HOOKS,
        writeFence: true,
      },
      startOpts({ agent: { session: 's1', id: 7 }, commands }),
      runner,
    );
  const options = start({});
  expect(options.sandbox?.filesystem?.allowWrite).toContain(commands.writable);
  expect(options.sandbox?.filesystem?.allowWrite).not.toContain(directory);
  // On a command it would pass for a hook.
  expect(start({ CLAUDE_PROJECT_DIR: '/p' }).env).not.toHaveProperty('CLAUDE_PROJECT_DIR');
  const prefix = options.env!.CLAUDE_CODE_SHELL_PREFIX!;
  expect(prefix.startsWith(commands.writable)).toBe(false);
  const through = (line: string, env: Record<string, string> = {}) => {
    const { stdout, status } = spawnSync(prefix, [line], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
    return { stdout, status };
  };
  const line = `a=(x 'y z'); echo "\${a[1]}"; exit 3`;
  expect(through(line)).toEqual({ stdout: 'y z\n', status: 3 });
  writeFileSync(join(notes, 'one'), '');
  expect(through(line)).toEqual({ stdout: 'run --noted --\ny z\n', status: 3 });
  // A hook of the user's is no command.
  expect(through('echo hook', { CLAUDE_PROJECT_DIR: '/p' })).toEqual({
    stdout: 'hook\n',
    status: 0,
  });
  const own = join(directory, 'own prefix');
  writeFileSync(own, '#!/bin/sh\necho "own $1"\nexec /bin/sh -c "$2"\n');
  chmodSync(own, 0o755);
  start({ CLAUDE_CODE_SHELL_PREFIX: `${own} -c` });
  expect(through('echo it')).toEqual({ stdout: 'run --noted --\nown -c\nit\n', status: 0 });
  expect(through('echo it', { CLAUDE_PROJECT_DIR: '/p' })).toEqual({
    stdout: 'own -c\nit\n',
    status: 0,
  });
  expect(existsSync(commands.writable)).toBe(false);
});
