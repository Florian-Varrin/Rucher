import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Runner, RunnerEvent, StartOpts } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { grokBuildHarness } from '../src/index.ts';

const FACT = 'NARWHAL-42';

const of = <T extends RunnerEvent['type']>(events: RunnerEvent[], type: T) =>
  events.filter((event) => event.type === type) as Extract<RunnerEvent, { type: T }>[];

function said(events: RunnerEvent[]): string {
  return of(events, 'message')
    .map((event) => event.text)
    .join('\n');
}

function lastContext(events: RunnerEvent[]) {
  return of(events, 'context').at(-1);
}

function watch(runner: Runner) {
  const events: RunnerEvent[] = [];
  const waiting: (() => void)[] = [];
  void (async () => {
    for await (const event of runner.events()) {
      events.push(event);
      if (event.type === 'permission') runner.resolvePermission(event.id, true);
      for (const wake of waiting.splice(0)) wake();
    }
    for (const wake of waiting.splice(0)) wake();
  })();
  const until = async (type: RunnerEvent['type'], count = 1) => {
    while (events.filter((event) => event.type === type).length < count) {
      if (events.some((event) => event.type === 'error')) break;
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    return events;
  };
  return { events, until };
}

function summaries(path: string) {
  try {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { status: string; fallback: boolean; fallbackPresent: boolean },
      );
  } catch {
    return [];
  }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'grok-live-'));
  const rucherHome = join(root, 'rucher');
  const directory = join(root, 'grok-build');
  const cwd = join(root, 'shop-api');
  const log = join(root, 'summary.jsonl');
  mkdirSync(rucherHome);
  mkdirSync(cwd);
  writeFileSync(log, '');
  const env = { ...process.env, RUCHER_HOME: rucherHome, LIVE_SUMMARY_LOG: log };
  const harness = grokBuildHarness({
    env,
    directory,
    sdk: fileURLToPath(new URL('./live-sdk.mjs', import.meta.url)),
    hooks: { preToolUse: () => undefined },
  });
  return { root, cwd, log, harness };
}

function opts(cwd: string, agent: boolean): StartOpts {
  return {
    cwd,
    dirs: [cwd],
    runDirectory: cwd,
    model: 'grok-4.7',
    effort: 'low',
    sessionId: 'shop-api',
    systemAppend: 'Answer briefly. Do not use tools. Do not ask questions.',
    ...(agent ? { agent: { session: 'shop-api', id: 1 } } : {}),
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'none' },
    access: agent ? 'isolated' : 'main',
    roots: [cwd],
    permissionMode: 'default',
  };
}

function compactOk(events: RunnerEvent[]) {
  return (
    of(events, 'compacted').some((event) => event.trigger === 'manual') &&
    of(events, 'compacting').some((event) => event.active === false && !event.error)
  );
}

// Runs the user's own Grok Build with their login: kept out of CI.
test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: an agent summarizes between turns, then as the first thing after a resume',
  async () => {
    const { root, cwd, log, harness } = setup();
    const start = opts(cwd, true);
    const models = await harness.models();
    const catalogueWindow = models.find((model) => model.id === 'grok-4.7')?.contextWindow;
    const runner = harness.start(start);
    const first = watch(runner);
    await first.until('run');
    await runner.send({
      id: 'plant',
      text: `Remember this shop fact: the warehouse code is ${FACT}. Reply with the single word pong.`,
    });
    await first.until('turn-end');
    const before = lastContext(first.events);
    await runner.compact!();
    await runner.send({
      id: 'behind',
      text: 'What is the warehouse code? Reply with the code only.',
    });
    await first.until('turn-end', 3);
    const compacted = of(first.events, 'compacted');
    const compactedAt = first.events.findIndex((event) => event.type === 'compacted');
    const behindAt = first.events.findIndex(
      (event) => event.type === 'delivered' && event.id === 'behind',
    );
    const afterTurn = lastContext(first.events);
    const ref = await runner.harnessRef;
    await runner.close();
    const resumed = harness.resume(ref, start);
    const second = watch(resumed);
    await second.until('run');
    await resumed.compact!();
    await second.until('turn-end');
    await resumed.send({
      id: 'after-resume',
      text: 'What is the warehouse code? Reply with the code only.',
    });
    await second.until('turn-end', 2);
    await resumed.close();
    const seen = summaries(log);
    const results = {
      path: 'agent',
      sdk: '1.7.0',
      model: of(first.events, 'run')[0]?.model,
      effort: of(first.events, 'run')[0]?.effort,
      catalogueWindow: catalogueWindow ?? null,
      gaugeWindow: before?.window ?? afterTurn?.window ?? null,
      betweenTurns: compactOk(first.events),
      afterResume: compactOk(second.events),
      behindReadAfter: compactedAt >= 0 && behindAt > compactedAt,
      contextBefore: before?.tokens ?? compacted[0]?.preTokens ?? null,
      preTokens: compacted[0]?.preTokens ?? null,
      contextAfterNextTurn: afterTurn?.tokens ?? null,
      contextAfterResumeTurn: lastContext(second.events)?.tokens ?? null,
      factSurvived: said(first.events).toUpperCase().includes(FACT),
      factSurvivedResume: said(second.events).toUpperCase().includes(FACT),
      summaryEvents: seen,
      fallbackSet: seen.some((entry) => entry.fallback),
      fallbackPresent: seen.some((entry) => entry.fallbackPresent),
      errors: [...of(first.events, 'error'), ...of(second.events, 'error')].map(
        (event) => event.message,
      ),
    };
    writeFileSync(join(root, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`LIVE_COMPACT_RESULTS ${JSON.stringify(results)}`);
    expect(results.betweenTurns).toBe(true);
    expect(results.behindReadAfter).toBe(true);
    expect(results.factSurvived).toBe(true);
    expect(results.afterResume).toBe(true);
    expect(results.factSurvivedResume).toBe(true);
  },
  420_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a main summarizes as the first thing after a resume',
  async () => {
    const { root, cwd, log, harness } = setup();
    const start = opts(cwd, false);
    const runner = harness.start(start);
    const first = watch(runner);
    await first.until('run');
    await runner.send({
      id: 'plant',
      text: `Remember this shop fact: the warehouse code is ${FACT}. Reply with the single word pong.`,
    });
    await first.until('turn-end');
    const before = lastContext(first.events);
    const ref = await runner.harnessRef;
    await runner.close();
    const resumed = harness.resume(ref, start);
    const second = watch(resumed);
    await second.until('run');
    await resumed.compact!();
    await second.until('turn-end');
    const resumeOk = compactOk(second.events);
    if (resumeOk) {
      await resumed.send({
        id: 'after-resume',
        text: 'What is the warehouse code? Reply with the code only.',
      });
      await second.until('turn-end', 2);
    }
    await resumed.close();
    const seen = summaries(log);
    const results = {
      path: 'main',
      contextBefore: before?.tokens ?? null,
      afterResume: resumeOk,
      resumePreTokens: of(second.events, 'compacted')[0]?.preTokens ?? null,
      contextAfterResumeTurn: lastContext(second.events)?.tokens ?? null,
      factSurvivedResume: said(second.events).toUpperCase().includes(FACT),
      summaryEvents: seen,
      fallbackSet: seen.some((entry) => entry.fallback),
      fallbackPresent: seen.some((entry) => entry.fallbackPresent),
      errors: [...of(first.events, 'error'), ...of(second.events, 'error')].map(
        (event) => event.message,
      ),
    };
    writeFileSync(join(root, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`LIVE_COMPACT_RESULTS ${JSON.stringify(results)}`);
    expect(results.afterResume).toBe(true);
    expect(results.factSurvivedResume).toBe(true);
  },
  420_000,
);
