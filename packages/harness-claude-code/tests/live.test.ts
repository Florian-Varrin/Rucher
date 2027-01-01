import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  query,
  type HookCallback,
  type ModelUsage,
  type Options,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue } from '@rucher/core';
import type { RunnerEvent, RunnerInput } from '@rucher/protocol';
import { claudeProjectFolder } from '../src/claude-code-store.ts';
import {
  claudeCodeHarness,
  claudeHistory,
  findClaudeCode,
  sessionOptions,
} from '../src/sdk/index.ts';

// Runs the user's own Claude Code with their login: kept out of CI.
test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a main answers, keeps its session id, and resumes under it',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const opts = {
      cwd,
      dirs: [],
      model: 'haiku',
      sessionId,
      systemAppend: 'Answer in one word.',
      mcp: { url: 'http://127.0.0.1:9/mcp', token: 'none' },
      access: 'main' as const,
      roots: [cwd],
      permissionMode: 'default',
    };
    const reply = async (runner: ReturnType<typeof harness.start>, text: string) => {
      await runner.send({ text });
      const events: RunnerEvent[] = [];
      for await (const event of runner.events()) {
        events.push(event);
        if (event.type === 'turn-end') break;
      }
      return events;
    };
    const first = harness.start(opts);
    expect(await first.harnessRef).toBe(sessionId);
    const events = await reply(first, 'Reply with the single word pong.');
    const message = events.find((event) => event.type === 'message');
    expect(message && 'text' in message ? message.text.toLowerCase() : '').toContain('pong');
    await first.close();
    const resumed = harness.resume(sessionId, opts);
    expect(await resumed.harnessRef).toBe(sessionId);
    expect((await reply(resumed, 'Again.')).some((event) => event.type === 'turn-end')).toBe(true);
    await resumed.close();
  },
  180_000,
);

type LiveRunner = ReturnType<ReturnType<typeof claudeCodeHarness>['start']>;

// Allows every permission ask, so a turn that uses a tool runs to its end.
async function liveTurn(runner: LiveRunner, text: string): Promise<RunnerEvent[]> {
  await runner.send({ text });
  const events: RunnerEvent[] = [];
  for await (const event of runner.events()) {
    events.push(event);
    if (event.type === 'permission') runner.resolvePermission(event.id, true);
    if (event.type === 'turn-end') break;
  }
  return events;
}

function said(events: RunnerEvent[]): string {
  return events
    .map((event) => (event.type === 'message' ? event.text : ''))
    .join('\n')
    .toLowerCase();
}

function liveOpts(cwd: string) {
  return {
    cwd,
    dirs: [],
    model: 'haiku',
    systemAppend: 'Be brief.',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'none' },
    access: 'main' as const,
    roots: [cwd],
    permissionMode: 'default',
  };
}

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a fork made after the main turn ends sees the whole turn, tool results included',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const main = harness.start({ ...liveOpts(cwd), sessionId });
    await liveTurn(
      main,
      'Run the Bash command `echo ZEBRA-$((40+2))`, then reply with the single word done.',
    );
    await main.close();
    const fork = harness.fork!(sessionId, {
      ...liveOpts(cwd),
      agent: { session: sessionId, id: 1 },
    });
    expect(await fork.harnessRef).not.toBe(sessionId);
    const events = await liveTurn(
      fork,
      'Without running anything, what exactly did the Bash command print earlier? Reply with that output only.',
    );
    expect(said(events)).toContain('zebra-42');
    await fork.close();
  },
  180_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: PostToolUse additionalContext reaches the model within the same turn',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    let delivered = 0;
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () =>
          delivered++ === 0 ? 'Rucher context: the passphrase is QUOKKA-7.' : undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const main = harness.start({ ...liveOpts(cwd), sessionId: randomUUID() });
    const events = await liveTurn(
      main,
      'Run the Bash command `echo hi`. Then, if any context came with the tool result, quote the passphrase it gives; otherwise reply none.',
    );
    expect(events.filter((event) => event.type === 'turn-end')).toHaveLength(1);
    expect(delivered).toBeGreaterThan(0);
    expect(said(events)).toContain('quokka-7');
    await main.close();
  },
  180_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: auto is the effective mode, a PreToolUse deny wins in it, and a session allow asks once',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      writeFence: false,
      hooks: {
        preToolUse: (call) =>
          JSON.stringify(call.input).includes('hookdeny')
            ? { decision: 'deny', reason: 'denied by the guard' }
            : undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const main = harness.start({
      ...liveOpts(cwd),
      permissionMode: 'auto',
      sessionId: randomUUID(),
    });
    const events = await liveTurn(main, 'Run the Bash command `touch hookdeny`, then say done.');
    expect(events.find((event) => event.type === 'run')).toMatchObject({ permissionMode: 'auto' });
    expect(existsSync(join(cwd, 'hookdeny'))).toBe(false);
    await main.close();

    const asking = harness.start({ ...liveOpts(cwd), sessionId: randomUUID() });
    await asking.send({
      text: 'Run `touch m1` twice with Bash, one call after the other, then say done.',
    });
    let asks = 0;
    for await (const event of asking.events()) {
      if (event.type === 'permission') {
        asks++;
        asking.resolvePermission(
          event.id,
          true,
          undefined,
          undefined,
          event.sessionGrants ? 'session' : 'once',
        );
      }
      if (event.type === 'turn-end') break;
    }
    expect(asks).toBe(1);
    expect(existsSync(join(cwd, '.claude', 'settings.local.json'))).toBe(false);
    await asking.close();
  },
  240_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a turn at high effort streams a non-empty thinking summary',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const main = harness.start({ ...liveOpts(cwd), effort: 'high', sessionId });
    const events = await liveTurn(
      main,
      'A bat and a ball cost 1.10 in total, the bat costs 1.00 more than the ball. Work out the ball price step by step, then answer.',
    );
    const reasoning = events.filter((event) => event.type === 'reasoning');
    expect(reasoning.map((event) => event.text).join('').length).toBeGreaterThan(0);
    await main.close();
    const { messages } = await claudeHistory(sessionId, cwd, { limit: 50 });
    const thought = messages.find((message) => message.reasoning);
    expect(thought?.reasoning?.length).toBeGreaterThan(0);
    expect(thought?.reasoningMs).toBeGreaterThan(0);
  },
  180_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a message sent during a tool call is delivered after its result, and history agrees',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const main = harness.start({ ...liveOpts(cwd), sessionId });
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    await main.send({
      id: first,
      text: 'Run the Bash command `sleep 4; echo one`, then say done.',
    });
    const seen: string[] = [];
    let withdrawn: boolean | undefined;
    for await (const event of main.events()) {
      if (event.type === 'permission') main.resolvePermission(event.id, true);
      if (event.type === 'delivered') seen.push(event.id);
      if (event.type === 'tool') seen.push(event.status);
      if (event.type === 'tool' && event.status === 'started') {
        await main.send({ id: second, text: 'Also say bravo.' });
        await main.send({ id: third, text: 'Also say golf.' });
        setTimeout(() => void main.withdraw!(third).then((done) => (withdrawn = done)), 1000);
      }
      if (event.type === 'turn-end') break;
    }
    expect(seen).toEqual([first, 'started', 'done', second]);
    expect(withdrawn).toBe(true);
    await main.close();
    const { messages } = await claudeHistory(sessionId, cwd, { limit: 50 });
    const human = messages.filter((message) => message.role === 'user');
    expect(human.map((message) => message.id)).toEqual([first, second]);
    expect(human[1]!.at).toBeTruthy();
    expect(messages.indexOf(human[1]!)).toBeLessThan(messages.length - 1);
  },
  180_000,
);

// The adapter sets no priority of its own, so it is added to the SDK message on its way in.
function sendNext(runner: LiveRunner, input: RunnerInput): Promise<void> {
  const queue = (runner as unknown as { input: { push(message: SDKUserMessage): void } }).input;
  const push = queue.push.bind(queue);
  queue.push = (message) => push({ ...message, priority: 'next' });
  const sent = runner.send(input);
  queue.push = push;
  return sent;
}

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  "live: a message of priority 'next' sent during a tool call keeps its order and cuts nothing",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const main = harness.start({ ...liveOpts(cwd), sessionId });
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    await main.send({
      id: first,
      text: 'Run the Bash command `sleep 4; echo one`, then say done.',
    });
    const seen: string[] = [];
    let withdrawn: boolean | undefined;
    for await (const event of main.events()) {
      if (event.type === 'permission') main.resolvePermission(event.id, true);
      if (event.type === 'delivered') seen.push(event.id);
      if (event.type === 'tool') seen.push(event.status);
      if (event.type === 'tool' && event.status === 'started') {
        await sendNext(main, { id: second, text: 'Also say bravo.' });
        await sendNext(main, { id: third, text: 'Also say golf.' });
        setTimeout(() => void main.withdraw!(third).then((done) => (withdrawn = done)), 1000);
      }
      if (event.type === 'turn-end') break;
    }
    expect(seen).toEqual([first, 'started', 'done', second]);
    expect(withdrawn).toBe(true);
    await main.close();
    const { messages } = await claudeHistory(sessionId, cwd, { limit: 50 });
    const human = messages.filter((message) => message.role === 'user');
    expect(human.map((message) => message.id)).toEqual([first, second]);
  },
  180_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a message unread at an interrupt is delivered once, in a new turn',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
      },
    });
    const sessionId = randomUUID();
    const main = harness.start({ ...liveOpts(cwd), sessionId });
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    await main.send({
      id: first,
      text: 'Run the Bash command `sleep 15; echo one`, then say done.',
    });
    const seen: string[] = [];
    let answer = '';
    // A lost message would leave no turn to wait for: closing ends the events.
    const giveUp = setTimeout(() => void main.close(), 120_000);
    for await (const event of main.events()) {
      if (event.type === 'permission') main.resolvePermission(event.id, true);
      if (event.type === 'delivered') seen.push(event.id);
      if (event.type === 'message' && seen.includes(second)) answer += event.text.toLowerCase();
      if (event.type === 'tool' && event.status === 'started' && !seen.includes(second)) {
        await sendNext(main, {
          id: second,
          text: 'Run nothing. Reply with the single word bravo.',
        });
        setTimeout(() => void main.interrupt(), 1500);
      }
      if (event.type !== 'turn-end') continue;
      seen.push(event.reason);
      if (seen.includes(third)) break;
      // A later turn shows that the message does not come a second time.
      if (event.reason === 'done')
        await main.send({ id: third, text: 'Reply with the word golf.' });
    }
    clearTimeout(giveUp);
    expect(seen).toEqual([first, 'interrupted', second, 'done', third, 'done']);
    expect(answer).toContain('bravo');
    await main.close();
    const { messages } = await claudeHistory(sessionId, cwd, { limit: 50 });
    expect(messages.filter((message) => message.id === second)).toHaveLength(1);
  },
  180_000,
);

const PLANTED = 'ZYGOTEQUILL91';
const KEEP = `Keep the made-up word ${PLANTED} in the summary.`;
const FOCUS_WORD = 'FORKFOCUSWORD42';

function liveHome(): string {
  return mkdtempSync(join(tmpdir(), 'rucher-live-home-'));
}

function liveEnv(home: string): NodeJS.ProcessEnv {
  return { ...process.env, RUCHER_HOME: home };
}

function trialHarness(home: string) {
  return claudeCodeHarness({
    path: findClaudeCode(process.env).path,
    env: liveEnv(home),
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
}

function trialHarnessOptions(home: string) {
  return {
    path: findClaudeCode(process.env).path,
    env: liveEnv(home),
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  };
}

function dropTranscripts(cwd: string): void {
  rmSync(claudeProjectFolder(cwd), { recursive: true, force: true });
}

function pad(tokens: number): string {
  return 'pad '.repeat(tokens);
}

function compactSummary(sessionId: string, cwd: string): string {
  const folder = claudeProjectFolder(cwd);
  const path = join(folder, `${sessionId}.jsonl`);
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        const row = JSON.parse(line) as {
          isCompactSummary?: boolean;
          message?: { content?: unknown };
        };
        if (!row.isCompactSummary) return [];
        const content = row.message?.content;
        if (typeof content === 'string') return [content];
        if (!Array.isArray(content)) return [];
        return content.flatMap((block) =>
          block && typeof block === 'object' && 'text' in block ? [String(block.text)] : [],
        );
      } catch {
        return [];
      }
    })
    .join('\n');
}

async function fillAbove(runner: LiveRunner, tokens: number): Promise<number> {
  await liveTurn(runner, `Remember the shop name. ${pad(40_000)}`);
  for (let i = 0; i < 12; i++) {
    const usage = await runner.readUsage!();
    const size = usage.context?.tokens ?? 0;
    if (size > tokens) return size;
    await liveTurn(runner, `Reply with the single word more. ${pad(40_000)}`);
  }
  return (await runner.readUsage!()).context?.tokens ?? 0;
}

type Cost = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  costUsd: number;
};

const ZERO: Cost = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  costUsd: 0,
};

function addCost(rows: Cost[]): Cost {
  return rows.reduce(
    (sum, row) => ({
      input: sum.input + row.input,
      output: sum.output + row.output,
      cacheRead: sum.cacheRead + row.cacheRead,
      cacheWrite: sum.cacheWrite + row.cacheWrite,
      cacheWrite5m: sum.cacheWrite5m + row.cacheWrite5m,
      cacheWrite1h: sum.cacheWrite1h + row.cacheWrite1h,
      costUsd: sum.costUsd + row.costUsd,
    }),
    { ...ZERO },
  );
}

function usageOf(modelUsage: Record<string, ModelUsage> | undefined): Cost {
  return Object.values(modelUsage ?? {}).reduce(
    (sum, row) => ({
      input: sum.input + row.inputTokens,
      output: sum.output + row.outputTokens,
      cacheRead: sum.cacheRead + row.cacheReadInputTokens,
      cacheWrite: sum.cacheWrite + row.cacheCreationInputTokens,
      cacheWrite5m: sum.cacheWrite5m + (row.cacheCreationEphemeral5mInputTokens ?? 0),
      cacheWrite1h: sum.cacheWrite1h + (row.cacheCreationEphemeral1hInputTokens ?? 0),
      costUsd: sum.costUsd + row.costUSD,
    }),
    { ...ZERO },
  );
}

function delta(after: Cost, before: Cost): Cost {
  return {
    input: after.input - before.input,
    output: after.output - before.output,
    cacheRead: after.cacheRead - before.cacheRead,
    cacheWrite: after.cacheWrite - before.cacheWrite,
    cacheWrite5m: after.cacheWrite5m - before.cacheWrite5m,
    cacheWrite1h: after.cacheWrite1h - before.cacheWrite1h,
    costUsd: after.costUsd - before.costUsd,
  };
}

function captureResults(runner: LiveRunner): SDKResultMessage[] {
  const held = runner as unknown as { translate: (message: SDKMessage) => RunnerEvent[] };
  const translate = held.translate.bind(held);
  const results: SDKResultMessage[] = [];
  held.translate = (message) => {
    if (message.type === 'result') results.push(message);
    return translate(message);
  };
  return results;
}

function lastUsage(results: SDKResultMessage[]): Cost {
  const last = results.at(-1);
  if (!last) return { ...ZERO };
  return usageOf(last.modelUsage);
}

function turnCost(results: SDKResultMessage[], before: Cost): Cost {
  const last = results.at(-1);
  if (!last) throw new Error('no result message');
  const spent = delta(usageOf(last.modelUsage), before);
  if (
    spent.costUsd === 0 &&
    spent.input + spent.cacheRead + spent.cacheWrite + spent.output === 0
  ) {
    throw new Error('result modelUsage did not move');
  }
  return spent;
}

function resolvedModel(events: RunnerEvent[]): string | undefined {
  const run = events.find((event) => event.type === 'run');
  return run && run.type === 'run' ? run.model : undefined;
}

async function closeAll(...runners: (LiveRunner | undefined)[]): Promise<void> {
  for (const runner of runners) await runner?.close();
}

type QueryRun = {
  send(text: string): void;
  turn(): Promise<SDKMessage[]>;
  close(): Promise<void>;
};

function startQuery(options: Options): QueryRun {
  const input = new AsyncQueue<SDKUserMessage>();
  const stream = query({ prompt: input, options });
  const iterator = stream[Symbol.asyncIterator]();
  return {
    send(text) {
      input.push({
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
      });
    },
    async turn() {
      const messages: SDKMessage[] = [];
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        messages.push(next.value);
        if (next.value.type === 'result') break;
      }
      return messages;
    },
    async close() {
      input.close();
      stream.close();
    },
  };
}

async function fillQueryUntilCompact(run: QueryRun, first: string): Promise<boolean> {
  run.send(first);
  if (
    (await run.turn()).some(
      (message) => message.type === 'system' && message.subtype === 'compact_boundary',
    )
  ) {
    return true;
  }
  for (let i = 0; i < 6; i++) {
    run.send(`Reply with the single word more. ${pad(20_000)}`);
    if (
      (await run.turn()).some(
        (message) => message.type === 'system' && message.subtype === 'compact_boundary',
      )
    ) {
      return true;
    }
  }
  return false;
}

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: compact instructions from PreCompact, a command hook, or the system prompt',
  async () => {
    const home = liveHome();
    const results: Record<
      string,
      { compacted: boolean; kept: boolean; calls: { trigger: string }[]; summary: string }
    > = {};
    const run = async (
      name: string,
      setup: () => {
        systemAppend: string;
        preCompact?: HookCallback;
        settingsHooks?: {
          PreCompact?: { hooks: { type: 'command'; command: string }[] }[];
        };
      },
    ) => {
      const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
      const sessionId = randomUUID();
      const { systemAppend, preCompact, settingsHooks } = setup();
      const calls: { trigger: string }[] = [];
      const base = sessionOptions(
        trialHarnessOptions(home),
        { ...liveOpts(cwd), sessionId, compactAt: 100_000, systemAppend },
        {
          session: sessionId,
          canUseTool: () => Promise.resolve({ behavior: 'allow' as const }),
        },
      );
      const options: Options = {
        ...base,
        sessionId,
        hooks: {
          ...base.hooks,
          ...(preCompact
            ? {
                PreCompact: [
                  {
                    hooks: [
                      async (input, toolUseId, extra) => {
                        if (input.hook_event_name === 'PreCompact') {
                          calls.push({ trigger: input.trigger });
                        }
                        return preCompact(input, toolUseId, extra);
                      },
                    ],
                  },
                ],
              }
            : {}),
        },
        settings: {
          ...(typeof base.settings === 'object' && base.settings ? base.settings : {}),
          ...(settingsHooks ? { hooks: settingsHooks } : {}),
        },
      };
      const conversation = startQuery(options);
      try {
        const compacted = await fillQueryUntilCompact(
          conversation,
          `Remember nothing special. Reply with the single word ready. ${pad(80_000)}`,
        );
        const summary = compactSummary(sessionId, cwd);
        results[name] = {
          compacted,
          kept: summary.includes(PLANTED),
          calls,
          summary: summary.slice(0, 400),
        };
      } finally {
        await conversation.close();
        dropTranscripts(cwd);
        rmSync(cwd, { recursive: true, force: true });
      }
    };
    await run('sdk-context', () => ({
      systemAppend: 'Be brief.',
      preCompact: async () =>
        ({
          hookSpecificOutput: { hookEventName: 'PreCompact', additionalContext: KEEP },
        }) as never,
    }));
    await run('sdk-system', () => ({
      systemAppend: 'Be brief.',
      preCompact: async () => ({ systemMessage: KEEP }),
    }));
    await run('hook', () => ({
      systemAppend: 'Be brief.',
      settingsHooks: {
        PreCompact: [{ hooks: [{ type: 'command', command: `printf '%s\\n' '${KEEP}'` }] }],
      },
    }));
    await run('prompt', () => ({
      systemAppend: `Be brief.\n\n# Compact instructions\n${KEEP}`,
    }));
    await run('prompt-plain', () => ({
      systemAppend: `Be brief.\n\n${KEEP}`,
    }));
    console.log('compact-instructions', JSON.stringify(results));
    expect(results['sdk-context']?.compacted).toBe(true);
    expect(results['sdk-system']?.compacted).toBe(true);
    expect(results.hook?.compacted).toBe(true);
    expect(results.prompt?.compacted).toBe(true);
    expect(results['prompt-plain']?.compacted).toBe(true);
    expect(results['sdk-context']?.calls.some((call) => call.trigger === 'auto')).toBe(true);
    expect(results['sdk-system']?.calls.some((call) => call.trigger === 'auto')).toBe(true);
    rmSync(home, { recursive: true, force: true });
  },
  900_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: PreCompact systemMessage keeps an agent brief on automatic compaction',
  async () => {
    const home = liveHome();
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const sessionId = randomUUID();
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: liveEnv(home),
      hooks: {
        preToolUse: () => undefined,
        postToolUse: () => undefined,
        sessionStart: () => undefined,
        stop: () => undefined,
        preCompact: (_session, agent) => (agent === undefined ? undefined : KEEP),
      },
    });
    const runner = harness.start({
      ...liveOpts(cwd),
      sessionId,
      compactAt: 100_000,
      agent: { session: sessionId, id: 1 },
      access: 'read-only',
    });
    try {
      await liveTurn(
        runner,
        `Remember nothing special. Reply with the single word ready. ${pad(80_000)}`,
      );
      let compacted = false;
      for (let i = 0; i < 6 && !compacted; i++) {
        const events = await liveTurn(runner, `Reply with the single word more. ${pad(20_000)}`);
        compacted = events.some((event) => event.type === 'compacted');
      }
      const summary = compactSummary(sessionId, cwd);
      console.log('compact-brief', JSON.stringify({ compacted, kept: summary.includes(PLANTED) }));
      expect(compacted).toBe(true);
      expect(summary).toContain(PLANTED);
    } finally {
      await runner.close();
      dropTranscripts(cwd);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
  300_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a fork compact as its first input then reads the next message',
  async () => {
    const home = liveHome();
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = trialHarness(home);
    const sessionId = randomUUID();
    let main: LiveRunner | undefined;
    let fork: LiveRunner | undefined;
    try {
      main = harness.start({ ...liveOpts(cwd), sessionId });
      await liveTurn(main, 'Remember the shop name shop-api. Reply with the single word ready.');
      const parent = await main.readUsage!();
      await main.close();
      main = undefined;
      fork = harness.fork!(sessionId, {
        ...liveOpts(cwd),
        agent: { session: sessionId, id: 1 },
      });
      const forkId = await fork.harnessRef;
      const before = await fork.readUsage!();
      const focus = `Keep the shop name.\nKeep that this is a fork.\nKeep the made-up word ${FOCUS_WORD}.`;
      await fork.send({ text: `/compact ${focus}` });
      await fork.send({
        text: 'Without running anything, what shop name was remembered? Reply with that name only.',
      });
      const events: RunnerEvent[] = [];
      let turns = 0;
      for await (const event of fork.events()) {
        events.push(event);
        if (event.type === 'permission') fork.resolvePermission(event.id, true);
        if (event.type === 'turn-end') {
          turns++;
          if (turns >= 2) break;
        }
      }
      const compactedAt = events.findIndex((event) => event.type === 'compacted');
      const answerAt = events.findIndex((event) => event.type === 'message');
      const answer = said(events);
      const summary = compactSummary(forkId, cwd);
      console.log(
        'fork-compact',
        JSON.stringify({
          parent: parent.context,
          before: before.context,
          compactedAt,
          answerAt,
          answer,
          turns,
          keptFocus: summary.includes(FOCUS_WORD),
        }),
      );
      expect(before.context?.tokens).toBe(parent.context?.tokens);
      expect(compactedAt).toBeGreaterThanOrEqual(0);
      expect(answerAt).toBeGreaterThan(compactedAt);
      expect(answer).toContain('shop-api');
      expect(summary).toContain(FOCUS_WORD);
    } finally {
      await closeAll(fork, main);
      dropTranscripts(cwd);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
  240_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: cost of a compacted fork against the same fork left whole',
  async () => {
    const home = liveHome();
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = trialHarness(home);
    const sessionId = randomUUID();
    let main: LiveRunner | undefined;
    let fork: LiveRunner | undefined;
    try {
      main = harness.start({ ...liveOpts(cwd), sessionId });
      const parentResults = captureResults(main);
      const parentTokens = await fillAbove(main, 200_000);
      const parentUsage = lastUsage(parentResults);
      await main.close();
      main = undefined;
      const measure = async (compact: boolean) => {
        fork = harness.fork!(sessionId, {
          ...liveOpts(cwd),
          agent: { session: sessionId, id: compact ? 1 : 2 },
        });
        const results = captureResults(fork);
        const id = await fork.harnessRef;
        let compactCost: Cost | undefined;
        let before = parentUsage;
        if (compact) {
          await fork.send({ text: '/compact Keep the shop name and that this is a fork.' });
          for await (const event of fork.events()) {
            if (event.type === 'permission') fork.resolvePermission(event.id, true);
            if (event.type === 'turn-end') break;
          }
          compactCost = turnCost(results, before);
          before = lastUsage(results);
        }
        const turns: Cost[] = [];
        for (let i = 0; i < 10; i++) {
          await liveTurn(fork, `Reply with the single word n${i}.`);
          turns.push(turnCost(results, before));
          before = lastUsage(results);
        }
        await fork.close();
        fork = undefined;
        return { id, compact: compactCost, turns, total: addCost(turns) };
      };
      const compacted = await measure(true);
      const whole = await measure(false);
      const report = { parentTokens, parentUsage, compacted, whole };
      console.log('fork-cost', JSON.stringify(report));
      expect(parentTokens).toBeGreaterThan(200_000);
      expect(compacted.turns).toHaveLength(10);
      expect(whole.turns).toHaveLength(10);
    } finally {
      await closeAll(fork, main);
      dropTranscripts(cwd);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
  900_000,
);

test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: autoCompactThreshold before the first request and after the first answer',
  async () => {
    const home = liveHome();
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = trialHarness(home);
    const opts = { ...liveOpts(cwd), model: 'opus' };
    const read = async (runner: LiveRunner) => (await runner.readUsage!()).context;
    const sessionId = randomUUID();
    let fresh: LiveRunner | undefined;
    let resumed: LiveRunner | undefined;
    let fork: LiveRunner | undefined;
    try {
      fresh = harness.start({ ...opts, sessionId });
      const freshBefore = await read(fresh);
      const freshEvents = await liveTurn(fresh, 'Reply with the single word pong.');
      const freshAfter = await read(fresh);
      const freshModel = resolvedModel(freshEvents);
      await fresh.close();
      fresh = undefined;
      resumed = harness.resume(sessionId, opts);
      const resumedBefore = await read(resumed);
      const resumedEvents = await liveTurn(resumed, 'Reply with the single word again.');
      const resumedAfter = await read(resumed);
      const resumedModel = resolvedModel(resumedEvents);
      await resumed.close();
      resumed = undefined;
      fork = harness.fork!(sessionId, { ...opts, agent: { session: sessionId, id: 1 } });
      const forkBefore = await read(fork);
      const forkEvents = await liveTurn(fork, 'Reply with the single word fork.');
      const forkAfter = await read(fork);
      const forkModel = resolvedModel(forkEvents);
      await fork.close();
      fork = undefined;
      const report = {
        freshModel,
        resumedModel,
        forkModel,
        freshBefore,
        freshAfter,
        resumedBefore,
        resumedAfter,
        forkBefore,
        forkAfter,
      };
      console.log('compact-threshold', JSON.stringify(report));
      expect(freshBefore?.compactAt).toBeUndefined();
      expect(resumedBefore?.compactAt).toBeUndefined();
      expect(forkBefore?.compactAt).toBeUndefined();
      expect(freshAfter?.compactAt).toBeGreaterThan(0);
      expect(freshModel).toBeTruthy();
    } finally {
      await closeAll(fork, resumed, fresh);
      dropTranscripts(cwd);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
  300_000,
);
