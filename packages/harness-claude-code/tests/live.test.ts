import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunnerEvent, RunnerInput } from '@rucher/protocol';
import { claudeCodeHarness, claudeHistory, findClaudeCode } from '../src/sdk/index.ts';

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
