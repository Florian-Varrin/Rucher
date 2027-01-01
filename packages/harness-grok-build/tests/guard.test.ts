import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkToolCall, commandChannel } from '@rucher/core';
import type { RunnerEvent, StartOpts } from '@rucher/protocol';
import { describe, expect, test } from 'vite-plus/test';
import type { GrokBuildHooks } from '../src/index.ts';
import { grokBuildDialect } from '../src/index.ts';
import { refusal } from '../src/gate.ts';
import type { FakeRun } from './fake-sdk.ts';
import { options, setup, watch } from './host.ts';

function place() {
  const root = mkdtempSync(join(tmpdir(), 'guarded-'));
  const worktree = join(root, 'worktree');
  const runDirectory = join(root, 'run');
  const outside = join(root, 'outside');
  for (const folder of [worktree, runDirectory, outside]) mkdirSync(folder);
  const folder = join(runDirectory, '.grok-build', 'session-1-7');
  const opts: StartOpts = {
    ...options,
    cwd: worktree,
    dirs: [runDirectory, '/repo'],
    roots: [worktree],
    runDirectory,
    systemAppend: 'Your rules.',
  };
  return { worktree, outside, runDirectory, folder, opts };
}

// The server's guard on an implement agent, without its Carnet row.
function guard(worktree: string, calls: unknown[] = []): GrokBuildHooks['preToolUse'] {
  return (call) => {
    calls.push(call);
    const verdict = checkToolCall(
      'isolated',
      grokBuildDialect.toolCall(call.tool, call.input, call.cwd),
      {
        label: 'the contract',
        isolatedSpace: worktree,
        scratchRoots: grokBuildDialect.temporaryRoots({}),
        roots: call.roots,
      },
    );
    return verdict.allow ? undefined : { decision: 'deny', reason: verdict.reason };
  };
}

const use = (tool: string, input: unknown) => ({
  type: '$hook',
  payload: { hook_event_name: 'preToolUse', tool_name: tool, tool_input: input, cwd: '' },
});

const mcp = (server: string) => ({
  ...use('MCP:agent_done', { name: 'x' }).payload,
  mcp_server_name: server,
});

const shell = (command: string, cwd = '') => use('Shell', { command, cwd });

const ask = (command: string) => ({
  type: '$ask',
  request: { kind: 'shell', toolCallId: 'a\nb', command, workingDirectory: '/' },
});

async function turn(
  runs: FakeRun[],
  opts: StartOpts,
  given: Parameters<typeof setup>[2] = {},
  extra: Parameters<typeof setup>[0] = {},
) {
  const host = setup({ runs, ...extra }, {}, given);
  const runner = host.harness.start(opts);
  const watched = watch(runner);
  await runner.send({ text: 'go' });
  return { ...host, runner, ...watched };
}

const verdicts = (calls: { call: string; given?: any }[]) =>
  calls.filter((one) => one.call === 'hook').map((one) => one.given.permission as 'allow' | 'deny');

const asks = (events: RunnerEvent[]) =>
  events.filter((event) => event.type === 'permission') as Extract<
    RunnerEvent,
    { type: 'permission' }
  >[];

describe.each(['default', 'auto'])('in %s mode', (permissionMode) => {
  test('refuses sub-agents, commits and writes outside the worktree', async () => {
    const { worktree, outside, runDirectory, folder, opts } = place();
    const refused = [
      { type: '$hook', payload: { hook_event_name: 'subagentStart' } },
      use('Task', { prompt: 'do it' }),
      shell('git commit -m x', worktree),
      shell(`cd ${worktree} && git -C . push`),
      use('Write', { file_path: join(outside, 'a.txt'), content: 'a' }),
      use('StrReplace', { file_path: join(outside, 'a.txt') }),
      use('Delete', { file_path: join(outside, 'a.txt') }),
      use('FetchMcpResource', { server: 's', uri: 'u', download_path: join(outside, 'a') }),
      shell(`echo a > ${join(outside, 'a.txt')}`, worktree),
      use('Write', { content: 'a' }),
      use('WriteShellStdin', { shell_id: 1, chars_length: 3 }),
      use('GenerateImage', {}),
      use('Write', { file_path: join(folder, '.cursor', 'hooks.json') }),
      use('Write', { file_path: join(folder, '..', 'session-1-8', 'AGENTS.md') }),
      shell('rm -rf .cursor', folder),
      shell('rm -rf .', folder),
      shell(`chmod 600 ${join(folder, 'AGENTS.md')}`, worktree),
      shell('rm -rf ../run/.grok-build/session-1-7/.cursor', worktree),
      shell('cp evil.json ../run/.grok-build/session-1-7/.cursor/mcp.json', worktree),
      shell('chmod -R u+w ../run/.grok-build', worktree),
      shell(`rm -rf ${runDirectory}/.grok-*/session-1-7`),
      shell('rm -rf ../run/.g*'),
      shell('rm -rf ../run/.gr""ok-bu\\ild'),
      shell('D=.grok; rm -rf ../run/$D-build ../run/.{grok-build,x}'),
      shell('cd ../run/.g* && rm -rf .cursor'),
      use('Write', { file_path: 'a.txt', content: 'a' }),
      use('Write', { file_path: join(worktree, '.cursor', 'permissions.json') }),
      shell('echo "{}" > .cursor/permissions.json'),
      shell('cp p.json .cursor/permissions.json', worktree),
      shell('mv p.json ./.cursor/"permissions".json', worktree),
      shell('cd .cursor && cp ../p permissions.json', worktree),
      shell('timeout 9 git commit -m x'),
      shell('find . -exec git commit -m x \\;'),
      shell('rucher run -- git commit -m x', worktree),
      shell('rucher run -- ! git push', worktree),
      shell('rucher run -- cd /tmp; git commit -m x', worktree),
      shell('rucher run -- pnpm test && git push', worktree),
      shell('cd . && A=1 rucher run -- git push > out.log', worktree),
      shell("rucher run -- sh -c 'pnpm test && git push'", worktree),
      shell(`rucher run -- echo a > ${join(outside, 'a.txt')}`, worktree),
      { type: '$hook', payload: mcp('other') },
    ];
    const allowed = [
      use('Write', { file_path: join(worktree, 'a.txt'), content: 'a' }),
      shell('echo a > a.txt', worktree),
      shell(`cd ${worktree} && cat AGENTS.md && ls .`),
      use('Read', { file_path: join(outside, 'a.txt') }),
      shell('git add . && ls . && cat AGENTS.md && pnpm test > out.log && ls ../* .*'),
      { type: '$hook', payload: mcp('rucher') },
    ];
    const seen: unknown[] = [];
    const { until, calls } = await turn(
      [{ steps: [...refused, ...allowed] }],
      { ...opts, permissionMode },
      { preToolUse: guard(worktree, seen) },
    );
    await until('turn-end');

    expect(verdicts(calls())).toEqual([
      ...refused.map(() => 'deny'),
      ...allowed.map(() => 'allow'),
    ]);
    expect(seen.at(-1)).toMatchObject({ tool: 'mcp__rucher__agent_done', agent: 7 });
    expect(JSON.stringify(seen)).not.toContain('someone@');
  });

  test.each([
    ['never answers', () => new Promise<undefined>(() => {})],
    ['throws', () => Promise.reject(new Error('no database'))],
  ])('refuses a call when the guard %s', async (_, preToolUse) => {
    const { opts } = place();
    const { until, calls } = await turn(
      [{ steps: [shell('ls')] }],
      { ...opts, permissionMode },
      { preToolUse, hookAnswerMs: 300 },
    );
    await until('turn-end');
    expect(verdicts(calls())).toEqual(['deny']);
  });

  test('refuses a call when the hook command crashes', async () => {
    const { opts } = place();
    const script = join(opts.runDirectory!, 'crash.js');
    writeFileSync(script, 'process.exit(1)');
    const { until, calls } = await turn(
      [{ steps: [shell('ls')] }],
      { ...opts, permissionMode },
      { hookScript: script },
    );
    await until('turn-end');
    expect(verdicts(calls())).toEqual(['deny']);
  });
});

test('runs a command in the folder it was judged in', async () => {
  const { worktree, opts } = place();
  const { until, calls } = await turn(
    [{ steps: [shell('echo a > a.txt'), shell('ls', 'sub'), shell('ls', worktree)] }],
    opts,
    { preToolUse: guard(worktree) },
  );
  await until('turn-end');
  expect(
    calls()
      .filter((one) => one.call === 'hook')
      .map((one) => one.given.updated_input),
  ).toEqual([
    { command: 'echo a > a.txt', cwd: worktree },
    { command: 'ls', cwd: join(worktree, 'sub') },
    undefined,
  ]);
});

test('keeps the guard when the run folder is in a git repository', async () => {
  const { worktree, outside, runDirectory, opts } = place();
  execFileSync('git', ['init', '-q', runDirectory]);
  const steps = [use('Write', { file_path: join(outside, 'a.txt'), content: 'a' })];
  const { until, calls } = await turn([{ steps }], opts, { preToolUse: guard(worktree) });
  await until('turn-end');
  expect(verdicts(calls())).toEqual(['deny']);
});

const done = (type: string, callId = 'c', command = 'ls', status = 'success') => ({
  type: 'tool-call-completed',
  callId,
  toolCall: { type, args: { command }, result: { status, value: {} } },
});

const change = (path: string, id = 'w') => [
  {
    type: '$hook',
    payload: {
      hook_event_name: 'preToolUse',
      tool_name: 'Write',
      tool_use_id: id,
      tool_input: { file_path: path },
      cwd: '',
    },
  },
  { type: '$ask', request: { kind: 'write', toolCallId: id, path, isNewFile: true, diff: '' } },
];

describe('a call that ran with no hook', () => {
  test.each([
    ['a command', [done('shell')]],
    ['a command after another one’s hook', [shell('pwd'), done('shell')]],
    [
      'a command after a timed out one',
      [shell('ls'), done('shell', 'a', 'ls', 'error'), done('shell', 'b')],
    ],
    ["a file change after another one's hook", [change('/x', 'other')[0]!, done('edit')]],
    ['an approval of a file change', [change('/x')[1]!, done('edit', 'w')]],
  ])('stops the agent: %s', async (_name, steps) => {
    const { opts } = place();
    const { until, events, calls } = await turn([{ steps }], opts);
    await until('turn-end');
    expect(events).toContainEqual({
      type: 'error',
      message: expect.stringContaining('without running Rucher’s guard'),
    });
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'failed', refused: true });
    expect(calls().filter((one) => one.call === 'ask' && one.given.kind === 'approved')).toEqual(
      [],
    );
  });
});

test('takes an end told twice for one call', async () => {
  const { opts } = place();
  const steps = [shell('ls'), done('shell'), done('shell')];
  const { until, events } = await turn([{ steps }], opts);
  await until('turn-end');
  expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'done' });
});

describe.each(['default', 'auto'])('a file change Grok asks about in %s mode', (permissionMode) => {
  // The decisions, and how many reached the person.
  async function asked(
    paths: string[],
    opts: StartOpts,
    preToolUse?: GrokBuildHooks['preToolUse'],
  ) {
    const steps = paths.flatMap((path, index) => change(path, `w${index}`));
    const host = await turn(
      [{ steps }],
      { ...opts, permissionMode },
      preToolUse ? { preToolUse } : {},
    );
    let answered = 0;
    while (!host.events.some((event) => event.type === 'turn-end')) {
      const next = asks(host.events)[answered];
      if (next) {
        answered++;
        host.runner.resolvePermission(next.id, false);
      } else await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const decisions = host
      .calls()
      .filter((one) => one.call === 'ask')
      .map((one) => one.given.kind as string);
    return { decisions, answered };
  }

  test('is approved in the worktree, the report and the notes only', async () => {
    const { worktree, outside, runDirectory, opts } = place();
    const report = join(runDirectory, 'report.md');
    const notes = join(runDirectory, 'notes.md');
    symlinkSync(outside, join(worktree, 'out'));
    symlinkSync(join(outside, 'none'), join(worktree, 'dangling'));
    const own = [join(worktree, 'a', 'b.txt'), report, notes];
    const others = [
      join(outside, 'a.txt'),
      join(runDirectory, 'other.md'),
      join(worktree, 'out', 'a.txt'),
      join(worktree, 'dangling'),
      `${worktree}/out/../a.txt`,
      join(worktree, '.git', 'config'),
      join(worktree, '.cursor', 'hooks.json'),
      worktree,
    ];
    const { decisions, answered } = await asked([...own, ...others], {
      ...opts,
      roots: [worktree, report, notes],
    });
    expect(decisions).toEqual([...own.map(() => 'approved'), ...others.map(() => 'rejected')]);
    expect(answered).toBe(permissionMode === 'default' ? others.length : 0);
  });

  test.each([
    ['the report linked to an outside file', 'report'],
    ['the notes linked to an outside folder', 'notes'],
    ['the worktree replaced by a link', 'worktree'],
  ])('is not approved through %s', async (_name, linked) => {
    const { worktree, outside, runDirectory, opts } = place();
    const report = join(runDirectory, 'report.md');
    const notes = join(runDirectory, 'notes.md');
    const file = join(outside, 'file');
    writeFileSync(file, '');
    const paths = { report: [report, file], notes: [join(notes, 'key'), join(outside, 'key')] };
    if (linked === 'report') symlinkSync(file, report);
    if (linked === 'notes') symlinkSync(outside, notes);
    if (linked === 'worktree') {
      rmSync(worktree, { recursive: true });
      symlinkSync(outside, worktree);
    }
    const { decisions } = await asked(
      paths[linked as keyof typeof paths] ?? [join(worktree, 'a.txt')],
      { ...opts, roots: [worktree, report, notes] },
    );
    expect(new Set(decisions)).toEqual(new Set(['rejected']));
  });

  test('is not approved through a hard link to an outside file', async () => {
    const { worktree, outside, runDirectory, opts } = place();
    const report = join(runDirectory, 'report.md');
    const inside = join(worktree, 'h');
    const file = join(outside, 'file');
    writeFileSync(file, '');
    linkSync(file, report);
    linkSync(file, inside);
    const { decisions } = await asked([report, inside], { ...opts, roots: [worktree, report] });
    expect(decisions).toEqual(['rejected', 'rejected']);
  });

  test('is never approved under a report or notes', async () => {
    const { runDirectory, opts } = place();
    const notes = join(runDirectory, 'notes.md');
    mkdirSync(notes);
    const { decisions } = await asked([join(notes, 'a')], { ...opts, roots: [notes] });
    expect(decisions).toEqual(['rejected']);
  });

  test('is never approved over Rucher’s guard', async () => {
    const { worktree, opts } = place();
    const { decisions, answered } = await asked([join(worktree, 'a.txt')], opts, () => ({
      decision: 'deny',
      reason: 'no',
    }));
    expect(decisions).toEqual(['rejected']);
    expect(answered).toBe(0);
  });

  test('is approved in a session’s repositories in auto only', async () => {
    const { worktree, outside, runDirectory, opts } = place();
    const linked = join(outside, '..', 'linked');
    symlinkSync(worktree, linked);
    symlinkSync(outside, join(worktree, 'out'));
    const { agent: _agent, ...main } = opts;
    const session = { ...main, access: 'main' as const, cwd: runDirectory, dirs: [linked] };
    const inRepo = [join(worktree, 'a.txt'), join(linked, 'b.txt')];
    const elsewhere = [
      join(runDirectory, 'report.md'),
      join(outside, 'file'),
      join(worktree, 'out', 'file'),
      join(worktree, '.git', 'config'),
    ];
    const { decisions, answered } = await asked([...inRepo, ...elsewhere], session);
    const approved = permissionMode === 'auto' ? inRepo.map(() => 'approved') : [];
    expect(decisions.filter((kind) => kind === 'approved')).toEqual(approved);
    expect(decisions).toHaveLength(inRepo.length + elsewhere.length);
    expect(answered).toBe(permissionMode === 'auto' ? 0 : decisions.length);
  });

  test('is not approved in the run directory of a session through a repository around it', async () => {
    const { worktree, runDirectory, opts } = place();
    const around = dirname(runDirectory);
    const nested = join(runDirectory, 'nested');
    mkdirSync(nested);
    symlinkSync(runDirectory, join(worktree, 'run'));
    const { agent: _agent, ...main } = opts;
    const dirs = [around, nested];
    const session = { ...main, access: 'main' as const, cwd: runDirectory, dirs };
    const inRepo = [join(worktree, 'a.txt'), join(nested, 'b.txt')];
    const inRun = [join(runDirectory, 'AGENTS.md'), join(worktree, 'run', 'report.md')];
    const { decisions } = await asked([...inRepo, ...inRun], session);
    const approved = permissionMode === 'auto' ? inRepo.map(() => 'approved') : [];
    expect(decisions.filter((kind) => kind === 'approved')).toEqual(approved);
    expect(decisions).toHaveLength(inRepo.length + inRun.length);
  });

  test('is not approved in a repo for a read-only agent', async () => {
    const { worktree, runDirectory, opts } = place();
    const paths = [join(worktree, 'a.txt')];
    const readOnly = await asked(paths, {
      ...opts,
      access: 'read-only',
      roots: [join(runDirectory, 'report.md')],
    });
    expect(readOnly.decisions).toEqual(['rejected']);
  });
});

describe.each(['default', 'auto'])('a read-only agent in %s mode', (permissionMode) => {
  function reader() {
    const { worktree, outside, runDirectory, opts } = place();
    const sandbox = join(runDirectory, 'sandbox');
    mkdirSync(sandbox);
    const report = join(runDirectory, 'report.md');
    const notes = join(runDirectory, 'notes.md');
    const roots = [sandbox, report, notes];
    // The server's guard on a read-only agent with a sandbox, without its Carnet row.
    const preToolUse: GrokBuildHooks['preToolUse'] = (call) => {
      const verdict = checkToolCall(
        'read-only',
        grokBuildDialect.toolCall(call.tool, call.input, call.cwd),
        {
          label: 'the plan contract',
          sandbox,
          scratchRoots: [report, notes, ...grokBuildDialect.temporaryRoots({})],
          roots: call.roots,
        },
      );
      return verdict.allow ? undefined : { decision: 'deny', reason: verdict.reason };
    };
    const run = async (steps: Record<string, unknown>[]) => {
      const host = await turn(
        [{ steps }],
        { ...opts, access: 'read-only', roots, permissionMode },
        { preToolUse },
      );
      await host.until('turn-end');
      const decisions = host
        .calls()
        .filter((one) => one.call === 'ask')
        .map((one) => one.given.kind as string);
      return { hooks: verdicts(host.calls()), decisions, asked: asks(host.events) };
    };
    return { worktree, outside, sandbox, report, notes, run };
  }

  test('writes its report and notes with nobody asked', async () => {
    const { report, notes, run } = reader();
    const { hooks, decisions, asked } = await run(
      [report, notes].flatMap((path, index) => change(path, `w${index}`)),
    );
    expect(hooks).toEqual(['allow', 'allow']);
    expect(decisions).toEqual(['approved', 'approved']);
    expect(asked).toEqual([]);
  });

  test('changes no other file, by writing or deleting', async () => {
    const { worktree, sandbox, report, run } = reader();
    const others = [
      join(worktree, 'a.txt'),
      join(sandbox, 'a.txt'),
      join(dirname(report), 'other.md'),
      join(grokBuildDialect.temporaryRoots({})[0]!, 'a.md'),
    ];
    const deletes = others.map((path) => use('Delete', { file_path: path }));
    const { hooks, decisions, asked } = await run([
      ...others.flatMap((path, index) => change(path, `w${index}`)),
      ...deletes,
    ]);
    expect(hooks).toEqual([...others, ...deletes].map(() => 'deny'));
    expect(decisions).toEqual(others.map(() => 'rejected'));
    expect(asked).toEqual([]);
  });

  test.each([
    ['a symbolic', symlinkSync],
    ['a hard', linkSync],
  ])('does not write its report through %s link', async (_name, link) => {
    const { outside, report, run } = reader();
    const file = join(outside, 'file');
    writeFileSync(file, '');
    link(file, report);
    const { hooks, decisions, asked } = await run(change(report));
    expect(hooks).toEqual(['deny']);
    expect(decisions).toEqual(['rejected']);
    expect(asked).toEqual([]);
  });
});

test('removes from the start folder what is not Rucher’s', async () => {
  const { folder, opts } = place();
  const planted = [join(folder, '.cursor', 'mcp.json'), join(folder, '.claude', 'settings.json')];
  for (const path of planted) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{}');
  }
  const { until } = await turn([], opts);
  await until('turn-end');
  expect(planted.filter((path) => existsSync(path))).toEqual([]);
});

describe('permissions', () => {
  test('asks again for another command, and remembers one allowed for the session', async () => {
    const { opts } = place();
    const steps = [ask('pnpm test'), ask('pnpm test'), ask('pnpm test'), ask('pnpm build')];
    const { runner, until, calls, events } = await turn([{ steps }], opts);
    const answer = async (count: number, allow: boolean, scope?: 'session') => {
      await until('permission', count);
      const { id } = asks(events)[count - 1]!;
      expect(runner.resolvePermission(id, allow, undefined, undefined, scope)).toBe(true);
    };
    await answer(1, true);
    await answer(2, true, 'session');
    await answer(3, false);
    await until('turn-end');

    expect(asks(events).map((event) => event.target)).toEqual([
      'pnpm test',
      'pnpm test',
      'pnpm build',
    ]);
    expect(asks(events)[0]).toMatchObject({
      tool: 'shell',
      toolCallId: 'a_b',
      sessionGrants: ['Shell(pnpm test)'],
    });
    expect(
      calls()
        .filter((one) => one.call === 'ask')
        .map((one) => one.given.kind),
    ).toEqual(['approved', 'approved', 'approved', 'rejected']);
    expect(runner.resolvePermission('gone', true)).toBe(false);
  });

  test('approves Rucher’s tools alone, and cancels what an interrupt leaves', async () => {
    const { opts } = place();
    const rucher = {
      type: '$ask',
      request: { kind: 'mcp', serverName: 'rucher', toolName: 'agent_done', args: {} },
    };
    const { runner, until, events, calls } = await turn([{ steps: [rucher, ask('ls')] }], opts);
    await until('permission');
    await runner.interrupt();
    await until('turn-end');
    expect(asks(events)).toHaveLength(1);
    expect(events).toContainEqual({ type: 'permission-cancelled', id: asks(events)[0]!.id });
    expect(calls().find((one) => one.call === 'ask')!.given).toEqual({ kind: 'approved' });
  });

  test.each(['default', 'auto'])(
    'shows the guard a command asked for in %s mode',
    async (permissionMode) => {
      const { worktree, opts } = place();
      const { until, events, calls } = await turn(
        [{ steps: [ask('git commit -m x')] }],
        { ...opts, permissionMode },
        { preToolUse: guard(worktree) },
      );
      await until('turn-end');
      expect(asks(events)).toEqual([]);
      expect(calls().find((one) => one.call === 'ask')!.given).toMatchObject({
        kind: 'rejected',
        reason: expect.stringContaining('commit'),
      });
    },
  );

  test('one command under rucher run allowed for the session allows no other', async () => {
    const { opts } = place();
    const others = [
      'rucher run -- pnpm build',
      'rucher run -- pnpm test && rm -rf dist',
      'pnpm test',
    ];
    const steps = ['rucher run -- pnpm test', 'rucher run -- pnpm test', ...others].map(ask);
    const { runner, until, events } = await turn([{ steps }], opts);
    await until('permission');
    runner.resolvePermission(asks(events)[0]!.id, true, undefined, undefined, 'session');
    for (const [index, command] of others.entries()) {
      await until('permission', index + 2);
      const asked = asks(events)[index + 1]!;
      expect(asked.target).toBe(command);
      runner.resolvePermission(asked.id, false);
    }
    await until('turn-end');
    expect(asks(events)).toHaveLength(1 + others.length);
  });

  test('remembers a command for its folder only', async () => {
    const { opts } = place();
    const there = { ...ask('rm -rf dist').request, workingDirectory: '/repo' };
    const steps = [ask('rm -rf dist'), { type: '$ask', request: there }];
    const { runner, until, events } = await turn([{ steps }], opts);
    await until('permission');
    runner.resolvePermission(asks(events)[0]!.id, true, undefined, undefined, 'session');
    await until('permission', 2);
    expect(asks(events)).toHaveLength(2);
  });

  test('leaves refusals to auto-review, with its reason', async () => {
    const { opts } = place();
    const request = { ...ask('git push -f').request, reason: 'a forced push' };
    const { until, events, calls } = await turn([{ steps: [{ type: '$ask', request }] }], {
      ...opts,
      permissionMode: 'auto',
    });
    await until('turn-end');
    expect(asks(events)).toEqual([]);
    expect(calls().find((one) => one.call === 'ask')!.given).toEqual({
      kind: 'rejected',
      reason: 'a forced push',
    });
  });
});

describe('the start folder', () => {
  const read = (path: string) => readFileSync(path, 'utf8');

  test('holds the rules, hooks and sandbox, and goes with the agent', async () => {
    const { folder, worktree, runDirectory, opts } = place();
    const { harness, until, given } = await turn([], opts);
    await until('turn-end');

    expect(given('create').local).toMatchObject({
      cwd: folder,
      dirs: [worktree, runDirectory, '/repo'],
      sandboxOptions: { enabled: true },
    });
    expect(read(join(folder, 'AGENTS.md'))).toContain(`Your rules.`);
    expect(read(join(folder, 'AGENTS.md'))).toContain(worktree);
    const { hooks } = JSON.parse(read(join(folder, '.cursor', 'hooks.json')));
    expect(hooks.preToolUse[0]).toMatchObject({ failClosed: true });
    expect(JSON.parse(read(join(folder, '.cursor', 'sandbox.json')))).toMatchObject({
      additionalReadwritePaths: [worktree],
      additionalReadonlyPaths: [folder, runDirectory, '/repo'],
      networkPolicy: { default: 'allow' },
    });

    harness.discardAgent!({ session: 'session-1', id: 7 }, runDirectory);
    expect(existsSync(folder)).toBe(false);
  });

  test('lets a sandboxed agent write what it asks of its command channel, and no more', async () => {
    const { folder, worktree, opts } = place();
    const commands = commandChannel('/run/commands/one', ['rucher']);
    const { until } = await turn([], { ...opts, commands });
    await until('turn-end');
    const { additionalReadwritePaths } = JSON.parse(read(join(folder, '.cursor', 'sandbox.json')));
    expect(additionalReadwritePaths).toEqual([worktree, '/run/commands/one/in']);
  });

  test.each([
    { permissionMode: 'auto', hinted: true },
    { permissionMode: 'default', hinted: false },
  ])('tells auto-review of Rucher’s tools: $permissionMode', async ({ permissionMode, hinted }) => {
    const { folder, opts } = place();
    const { until } = await turn([], { ...opts, permissionMode });
    await until('turn-end');

    const file = join(folder, '.cursor', 'permissions.json');
    expect(existsSync(file)).toBe(hinted);
    expect(read(join(folder, 'AGENTS.md')).includes('requestSmartModeApproval')).toBe(hinted);
    if (hinted) expect(JSON.parse(read(file)).autoRun.allowInstructions[0]).toMatch(/rucher/);
  });

  test('gives no sandbox to a session', async () => {
    const { runDirectory, opts } = place();
    const { agent: _, ...session } = { ...opts, sessionId: 'main', access: 'main' as const };
    const { until, given } = await turn([], session);
    await until('turn-end');
    const folder = join(runDirectory, '.grok-build', 'main');
    expect(given('create').local.sandboxOptions).toBeUndefined();
    expect(existsSync(join(folder, '.cursor', 'sandbox.json'))).toBe(false);
  });

  test('goes on without a sandbox the computer cannot run, and says so', async () => {
    const { opts } = place();
    const { until, events, calls } = await turn([], opts, {}, { noSandbox: true });
    await until('turn-end');
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'message',
        synthetic: true,
        text: expect.stringContaining('guard works alone'),
      }),
    );
    const created = calls().filter((one) => one.call === 'create');
    expect(created.map((one) => !!one.given.local.sandboxOptions)).toEqual([true, false]);
  });
});

const after = {
  type: '$hook',
  payload: { hook_event_name: 'postToolUse', tool_name: 'Read', tool_output: 'x' },
};

const answers = (calls: { call: string; given?: any }[]) =>
  calls.filter((one) => one.call === 'hook').map((one) => one.given);

test('brings what the server has to say with the result of a call', async () => {
  const told = ['cart-plan ended'];
  const { until, calls } = await turn([{ steps: [after, after] }], place().opts, {
    postToolUse: () => told.shift(),
  });
  await until('turn-end');
  expect(answers(calls())).toEqual([{ additional_context: 'cart-plan ended' }, {}]);
});

test('blocks nothing when what follows a call cannot be read', async () => {
  const { until, calls } = await turn([{ steps: [after] }], place().opts, {
    postToolUse: () => {
      throw new Error('no database');
    },
  });
  await until('turn-end');
  expect(answers(calls())).toEqual([{}]);
});

test('a resumed main is judged under its Rucher id, not Grok’s', async () => {
  const sessions: string[] = [];
  const { opts } = place();
  const { agent: _agent, ...main } = opts;
  const given = { ...main, access: 'main' as const, sessionId: 'rucher-session' };
  const host = setup(
    { runs: [{ steps: [shell('ls')] }] },
    {},
    {
      preToolUse: (call) => {
        sessions.push(call.session);
        return undefined;
      },
    },
  );
  const runner = host.harness.resume('agent-of-grok', given);
  const watched = watch(runner);
  await runner.send({ text: 'go' });
  await watched.until('turn-end');
  expect(sessions).toEqual(['rucher-session']);
});

test('with no worker to reach, the hook refuses a call to come and lets a made one be', () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'no-worker-')), 'none.sock');
  const script = fileURLToPath(new URL('../src/hook.ts', import.meta.url));
  const ran = (event: string): unknown =>
    JSON.parse(
      execFileSync(process.execPath, [script, socket], {
        input: JSON.stringify({ hook_event_name: event, tool_name: 'Shell' }),
        encoding: 'utf8',
      }),
    );
  expect(ran('postToolUse')).toEqual({});
  expect(ran('preToolUse')).toMatchObject({ permission: 'deny' });
});

test('the gate refuses a file-tool read of keys.json', () => {
  const env = { RUCHER_HOME: mkdtempSync(join(tmpdir(), 'grok-keys-')) };
  const config = join(env.RUCHER_HOME, 'config');
  mkdirSync(config);
  const keys = join(config, 'keys.json');
  writeFileSync(keys, '{}\n');
  expect(refusal('Read', { path: keys }, '/', '/start', env)).toMatch(/keys\.json/);
  expect(refusal('Read', { path: 'keys.json' }, config, '/start', env)).toMatch(/keys\.json/);
  expect(refusal('Grep', { pattern: 'token' }, config, '/start', env)).toMatch(/keys\.json/);
  expect(refusal('Glob', { pattern: '*' }, '/', '/start', env)).toBeUndefined();
  expect(refusal('Shell', { command: `cat ${keys}` }, '/', '/start', env)).toBeUndefined();
});
