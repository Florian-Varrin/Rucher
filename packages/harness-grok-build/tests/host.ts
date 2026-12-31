import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Runner, RunnerEvent, StartOpts } from '@rucher/protocol';
import { afterEach } from 'vite-plus/test';
import {
  type GrokBuildHarnessOptions,
  type GrokBuildHooks,
  grokBuildHarness,
} from '../src/index.ts';
import { catalogue } from './catalogue.ts';
import type { FakeScript } from './fake-sdk.ts';

export const runners: Runner[] = [];

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
});

export function setup(
  script: FakeScript,
  env: Record<string, string> = {},
  extra: Partial<Omit<GrokBuildHarnessOptions, 'hooks'>> & {
    preToolUse?: GrokBuildHooks['preToolUse'];
    postToolUse?: GrokBuildHooks['postToolUse'];
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'grok-'));
  const file = join(home, 'script.json');
  const log = join(home, 'log.jsonl');
  // Read by each process as it starts.
  const play = (next: FakeScript) =>
    writeFileSync(file, JSON.stringify({ models: catalogue, ...next }));
  play(script);
  writeFileSync(log, '');
  const started: { pid: number; mark: string }[] = [];
  const { preToolUse, postToolUse, ...rest } = extra;
  const harness = grokBuildHarness({
    env: { PATH: process.env.PATH, FAKE_GROK: file, FAKE_GROK_LOG: log, ...env },
    directory: join(home, 'grok-build'),
    sdk: fileURLToPath(new URL('./fake-sdk.ts', import.meta.url)),
    ...rest,
    hooks: {
      preToolUse: preToolUse ?? (() => undefined),
      ...(postToolUse ? { postToolUse } : {}),
      processStarted: (_session, _agent, pid, mark) => started.push({ pid, mark }),
    },
  });
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { call: string; given?: any });
  const given = (call: string) => calls().find((one) => one.call === call)?.given;
  return { home, harness, calls, given, started, play };
}

export const options: StartOpts = {
  cwd: '/run',
  dirs: ['/repo'],
  model: 'grok-4.7',
  effort: 'high',
  systemAppend: '',
  env: { RUCHER_SESSION_ID: 'session-1' },
  agent: { session: 'session-1', id: 7 },
  mcp: { url: 'http://127.0.0.1:1/mcp', token: 'token' },
  access: 'isolated',
  roots: ['/repo'],
  permissionMode: 'default',
};

export function watch(runner: Runner) {
  runners.push(runner);
  const events: RunnerEvent[] = [];
  const waiting: (() => void)[] = [];
  void (async () => {
    for await (const event of runner.events()) {
      events.push(event);
      for (const wake of waiting.splice(0)) wake();
    }
    for (const wake of waiting.splice(0)) wake();
  })();
  const until = async (type: RunnerEvent['type'], count = 1) => {
    while (events.filter((event) => event.type === type).length < count) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    return events;
  };
  return { events, until };
}
