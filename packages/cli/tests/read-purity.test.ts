import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Carnet,
  createWorkspace,
  openCarnet,
  rulesVersion,
  statusLinePath,
} from '@rucher/core';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  postToolUse,
  sessionEnd,
  sessionStart,
  stopHook,
  subagentStop,
  userPromptSubmit,
} from '../src/commands/hook.ts';
import { logOnce } from '../src/commands/log.ts';
import { reportOnce } from '../src/commands/report.ts';
import { statusOnce, statusWatch } from '../src/commands/status.ts';
import { launchVersionEnv } from '../src/update-notice.ts';
import { makeCarnet, makeIo, SESSION, tempDirectory } from './helpers.ts';

afterEach(() => vi.useRealTimers());

function totalChanges(carnet: Carnet): number {
  return Number(
    (carnet.db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n,
  );
}

// A paired fork done but never stopped, far past the publish fallback.
function overdue() {
  const made = makeCarnet();
  const { carnet, root } = made;
  const report = join(root, 'late.md');
  writeFileSync(report, '# late\n\n## Done\n\nx\n');
  carnet.agents.start(SESSION, { name: 'late', task: 't', kind: 'research' });
  carnet.agents.pairSubagent(SESSION, 'id-late');
  carnet.agents.finish(SESSION, 'late', { reportPath: report, hasQuestions: false });
  for (let index = 0; index < 300; index++) carnet.now();
  return made;
}

test('status, report and log never write', async () => {
  const { carnet } = overdue();
  const before = totalChanges(carnet);
  await statusOnce(carnet, makeIo(), {});
  await statusOnce(carnet, makeIo(), { all: true });
  await statusOnce(carnet, makeIo(), { kind: 'research' });
  reportOnce(carnet, makeIo(), 'late', {});
  logOnce(carnet, makeIo(), { count: 20 });
  expect(totalChanges(carnet)).toBe(before);
  expect(carnet.agents.require(SESSION, 'late').status).toBe('running');
});

test('a status --watch tick publishes an overdue fork and refreshes its status line', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const { carnet } = overdue();
  const io = makeIo();
  const controller = new AbortController();
  const done = statusWatch(carnet, io, { intervalMilliseconds: 5, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(5);
  controller.abort();
  await done;
  expect(carnet.agents.require(SESSION, 'late').status).toBe('review');
  expect(existsSync(statusLinePath(SESSION, io.env))).toBe(true);
});

type Hook = (stdin: string, io: ReturnType<typeof makeIo>) => number;

function hookedOverdue() {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  const root = workspace.runDirectory;
  const env = {
    ...home,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
    ...launchVersionEnv,
  };
  const send = (hook: Hook, extra = {}) =>
    hook(JSON.stringify({ session_id: SESSION, cwd: root, ...extra }), makeIo({ env }));
  const withOpen = <T>(use: (carnet: Carnet) => T): T => {
    const carnet = openCarnet({ cwd: root, env });
    try {
      return use(carnet);
    } finally {
      carnet.close();
    }
  };
  send(sessionStart, { source: 'startup' });
  withOpen((carnet) => {
    carnet.agents.start(SESSION, { name: 'late', task: 't', kind: 'research' });
    carnet.agents.pairSubagent(SESSION, 'id-late');
    carnet.agents.finish(SESSION, 'late', {
      reportPath: join(root, 'late.md'),
      hasQuestions: false,
    });
    carnet.db.prepare("UPDATE agents SET done_at = '2000-01-01T00:00:00.000Z'").run();
  });
  const status = () => withOpen((carnet) => carnet.agents.require(SESSION, 'late').status);
  return { send, status };
}

test.each([
  ['Stop', stopHook, {}],
  ['SubagentStop', subagentStop, { agent_id: 'unknown-subagent' }],
  ['UserPromptSubmit', userPromptSubmit, { prompt: 'go' }],
  ['SessionEnd', sessionEnd, { reason: 'exit' }],
] as const)('the %s hook publishes an overdue fork', (_name, hook, extra) => {
  const { send, status } = hookedOverdue();
  send(postToolUse, { tool_name: 'Read' });
  expect(status()).toBe('running');
  send(hook as Hook, extra);
  expect(status()).toBe('review');
});
