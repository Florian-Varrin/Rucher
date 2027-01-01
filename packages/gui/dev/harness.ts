import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AsyncQueue } from '@rucher/core';
import type {
  Harness,
  HarnessCommand,
  Runner,
  RunnerEvent,
  RunnerInput,
  StartOpts,
  ToolCategory,
} from '@rucher/protocol';
import { mockCall } from '../src/mock/history.ts';

export interface TranscriptEntry {
  id: string;
  // Places the server's lines among the messages of a reloaded thread.
  at: string;
  role: 'user' | 'assistant';
  text: string;
  kind?: 'event';
  ref?: string;
  reasoning?: string;
  reasoningMs?: number;
  tools?: {
    id: string;
    name: string;
    line: string;
    category: ToolCategory;
    raw: Record<string, string>;
    status: 'done' | 'failed';
    error?: string;
  }[];
}

const CONTEXT = /^<rucher-context>\n([\s\S]*?)\n<\/rucher-context>\s*/;

// By conversation id, for chat.history.
export type Transcripts = Map<string, TranscriptEntry[]>;

export interface ScriptOptions {
  transcripts?: Transcripts;
  // The pause between two events of a turn, so a client sees it stream.
  stepMs?: number;
  // The turn to play for a text, instead of the default ones.
  script?: (said: string, stage: Stage) => Step[] | undefined;
  // The models it lists, the first the default.
  models?: string[];
}

export type Step =
  | { wait: number; event: RunnerEvent }
  | { wait: number; run: () => void | Promise<void> };

// What a script builds its turn from.
export interface Stage {
  opts: StartOpts;
  // The agent's name, from its brief; undefined for a session's main.
  agent: string | undefined;
  stepMs: number;
  transcript: TranscriptEntry[];
  think(messageId: string, text: string, durationMs: number): Step[];
  reply(messageId: string, text: string, tokens: number, window: number): Step[];
  // What was sent during the turn is read now.
  drain(): Step;
  // The turn waits here until that file exists, or the turn is interrupted.
  until(path: string): Step;
  // Asks for the command, then plays what `after` gives for the answer.
  ask(command: string, after: (allow: boolean) => Step[]): Step;
  // agent_done, with a report of that text.
  handIn(report: string, extras?: object): Step;
}

export async function callTool(opts: StartOpts, name: string, args: object): Promise<string> {
  const response = await fetch(opts.mcp.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.mcp.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  return response.text();
}

const HANDED = `## Understanding

Carts never expire.

## Plan

1. Add an expiry to carts.

## Done

- carts expire

## Commit message

Expire carts

## For the main

A day is enough.
`;

const EXTRAS: Record<string, object> = {
  questions: {
    questions: [
      { text: 'Which client?', recommendation: 'ioredis', alternatives: ['node-redis'] },
      { text: 'Which TTL?', recommendation: '300 seconds' },
    ],
  },
  findings: {
    findings: [
      { severity: 'blocking', text: 'The expiry is never set' },
      { severity: 'to_fix', text: 'Rename the constant' },
    ],
  },
};

const WORK: { name: string; input: Record<string, string>; output: string; failed?: boolean }[] = [
  { name: 'Read', input: { file_path: 'src/cache.ts' }, output: 'export const cache = …' },
  { name: 'Grep', input: { pattern: 'createClient' }, output: 'src/redis.ts' },
  {
    name: 'Bash',
    input: { command: 'pnpm test' },
    output: '2 tests failed: cache.test.ts',
    failed: true,
  },
  { name: 'Edit', input: { file_path: 'src/cache.ts' }, output: 'ok' },
  { name: 'Bash', input: { command: 'pnpm test' }, output: '12 tests passed' },
];

// A scripted main or agent, so the dev server needs no model. Each turn streams: reasoning, then the
// reply's text in deltas. A text that starts with "work ", or an agent's brief, runs tool calls
// first, thinking again halfway, one of them failing; one that starts with "ask " asks a permission for that command, as
// does a brief with an "ask <command>" line; one that starts with "question " asks it with
// AskUserQuestion (a part starting with `*` takes several picks); a session told "suggest <text>" then proposes that next message; an agent told
// "hand in", "hand in questions" or "hand in findings" calls agent_done. The server's
// `<rucher-context>` lines are information: never echoed.
class ScriptedRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly pending = new Map<
    string,
    (allow: boolean, answers?: Record<string, string | string[]>) => void
  >();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly transcript: TranscriptEntry[];

  private readonly stepMs: number;
  private briefed: boolean;
  private busy = false;
  // Sent during a turn: read after its next tool result, else as the next turn's prompt.
  private readonly waiting: RunnerInput[] = [];

  private readonly opts: StartOpts;
  private readonly script: ScriptOptions['script'];

  constructor(
    id: string,
    stepMs: number,
    transcripts: Transcripts,
    opts: StartOpts,
    script?: ScriptOptions['script'],
  ) {
    this.script = script;
    const agent = opts.agent !== undefined;
    this.id = id;
    this.opts = opts;
    this.stepMs = stepMs;
    this.briefed = !agent;
    this.harnessRef = Promise.resolve(id);
    this.transcript = transcripts.get(id) ?? [];
    if (this.transcript.length > 0) this.briefed = true;
    transcripts.set(id, this.transcript);
  }

  send(input: RunnerInput): Promise<void> {
    if (this.busy) {
      this.waiting.push(input);
      return Promise.resolve();
    }
    return this.take(input);
  }

  async steer(input: RunnerInput): Promise<'delivered'> {
    await this.send(input);
    return 'delivered';
  }

  withdraw(id: string): Promise<boolean> {
    const index = this.waiting.findIndex((input) => input.id === id);
    if (index >= 0) this.waiting.splice(index, 1);
    return Promise.resolve(index >= 0);
  }

  private read(input: RunnerInput): void {
    this.transcript.push({
      at: new Date().toISOString(),
      id: input.id ?? randomUUID(),
      role: 'user',
      text: input.text,
    });
    if (input.id) this.output.push({ type: 'delivered', id: input.id });
  }

  private turnEnds(reason: 'done' | 'interrupted' | 'failed'): void {
    this.output.push({ type: 'turn-end', reason });
    this.busy = false;
    const next = this.waiting.shift();
    if (next) void this.take(next);
  }

  private take(input: RunnerInput): Promise<void> {
    this.busy = true;
    this.output.push({ type: 'activity', activity: 'working' });
    this.read(input);
    const messageId = randomUUID();
    const said = input.text.replace(CONTEXT, '');
    const scripted = this.script?.(said, this.stage());
    if (scripted) {
      this.play(scripted);
      return Promise.resolve();
    }
    // `limit`, `limit 2h`, `limit 30h opus`: out of tokens.
    const limit = /^limit(?: (\d+)h)?(?: (\w+))?$/.exec(said);
    if (limit) {
      const [, hours, model] = limit;
      this.play([
        {
          wait: this.stepMs,
          event: {
            type: 'out-of-tokens',
            ...(hours
              ? { until: new Date(Date.now() + Number(hours) * 3_600_000).toISOString() }
              : {}),
            ...(model ? { models: [model] } : {}),
          },
        },
        { wait: 0, event: { type: 'error', message: "You've hit your limit" } },
        { wait: 0, event: { type: 'turn-end', reason: 'failed' } },
      ]);
      return Promise.resolve();
    }
    const proposed = /^suggest (.+)$/s.exec(said)?.[1];
    if (proposed && this.opts.suggest) {
      this.play([
        ...this.reply(messageId, 'Noted.'),
        { wait: this.stepMs, event: { type: 'suggestion', text: proposed } },
      ]);
      return Promise.resolve();
    }
    const question = /^question (.+)$/s.exec(said)?.[1];
    if (question) return this.ask(messageId, question);
    const handed = this.opts.agent && /^hand in(?: (questions|findings))?$/.exec(said);
    if (handed) return this.handIn(messageId, handed[1]);
    if (/^\/compact\b/.test(said)) {
      this.play(this.compaction());
      return Promise.resolve();
    }
    const command = this.briefed ? /^ask (.+)$/s.exec(said)?.[1] : /^ask (.+)$/m.exec(said)?.[1];
    if (command) this.briefed = true;
    if (command) {
      this.permission(command, (allow) =>
        this.reply(messageId, allow ? `Ran ${command}.` : 'Denied: nothing ran.'),
      );
      return Promise.resolve();
    }
    const working = /^work\b/.test(said) || !this.briefed;
    this.briefed = true;
    const steps: Step[] = this.think(
      messageId,
      `The user wrote "${said.split('\n')[0]}". ${working ? 'Check the cache first.' : 'Answer in kind.'}`,
    );
    if (working) {
      for (const [index, call] of WORK.entries()) {
        const id = `${messageId}-${index}`;
        if (index === 2) {
          steps.push(
            ...this.think(`${messageId}-2`, 'The search found the client: run the tests.'),
          );
        }
        steps.push(
          {
            wait: this.stepMs,
            event: {
              type: 'tool',
              id,
              ...mockCall(call.name, call.input),
              raw: call.input,
              status: 'started',
            },
          },
          {
            wait: this.stepMs * 2,
            event: {
              type: 'tool',
              id,
              ...mockCall(call.name, call.input),
              raw: null,
              status: call.failed ? 'failed' : 'done',
              output: call.output,
            },
          },
          {
            wait: 0,
            run: () =>
              void this.transcript.push({
                at: new Date().toISOString(),
                id: randomUUID(),
                role: 'assistant',
                text: '',
                tools: [
                  {
                    id,
                    ...mockCall(call.name, call.input),
                    raw: call.input,
                    status: call.failed ? 'failed' : 'done',
                    ...(call.failed ? { error: call.output } : {}),
                  },
                ],
              }),
          },
          this.drain(),
        );
      }
    }
    const text = working
      ? 'Done: the cache client is in src/cache.ts, and the tests pass again.'
      : `echo: ${said}`;
    this.play([...steps, ...this.reply(working ? randomUUID() : messageId, text)]);
    return Promise.resolve();
  }

  private stage(): Stage {
    return {
      opts: this.opts,
      agent: this.opts.agent && this.name(),
      stepMs: this.stepMs,
      transcript: this.transcript,
      think: (messageId, text, durationMs) => this.think(messageId, text, durationMs),
      reply: (messageId, text, tokens, window) => this.reply(messageId, text, tokens, window),
      drain: () => this.drain(),
      until: (path) => ({ wait: 0, run: () => this.until(path) }),
      ask: (command, after) => ({ wait: 0, run: () => this.permission(command, after) }),
      handIn: (report, extras) => ({
        wait: 0,
        run: async () => void (await this.done(report, extras)),
      }),
    };
  }

  private until(path: string): Promise<void> {
    return new Promise((resolve) => {
      const look = () => {
        if (existsSync(path)) return resolve();
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          look();
        }, 100);
        this.timers.add(timer);
      };
      look();
    });
  }

  // Its brief names it.
  private name(): string | undefined {
    return /You are agent `([^`]+)`/.exec(this.transcript[0]?.text ?? '')?.[1];
  }

  private drain(): Step {
    return { wait: 0, run: () => this.waiting.splice(0).forEach((input) => this.read(input)) };
  }

  private permission(command: string, after: (allow: boolean) => Step[]): void {
    const id = randomUUID();
    const tool = {
      id: `tool-${id}`,
      ...mockCall('Bash', { command }),
      line: `runs \`${command}\``,
      category: 'run' as const,
      raw: { command },
    };
    this.output.push({ type: 'tool', ...tool, status: 'started' });
    this.pending.set(id, (allow) => {
      this.output.push({
        type: 'tool',
        ...tool,
        raw: null,
        status: allow ? 'done' : 'failed',
        output: allow ? 'added 1 package' : 'denied by the user',
      });
      this.play(after(allow));
    });
    this.output.push({ type: 'activity', activity: 'waiting' });
    this.output.push({
      type: 'permission',
      id,
      tool: tool.name,
      line: tool.line,
      category: tool.category,
      act: tool.act,
      args: command,
      raw: tool.raw,
      toolCallId: tool.id,
      cause: 'mode',
      sessionGrants: [`Bash(${command})`],
    });
  }

  // The thinking arrives as an event and lands in the transcript as an entry of its own.
  private think(messageId: string, text: string, durationMs = this.stepMs * 2): Step[] {
    return [
      { wait: durationMs, event: { type: 'reasoning', messageId, text, durationMs } },
      {
        wait: 0,
        run: () =>
          void this.transcript.push({
            at: new Date().toISOString(),
            id: randomUUID(),
            role: 'assistant',
            text: '',
            ref: messageId,
            reasoning: text,
            reasoningMs: durationMs,
          }),
      },
    ];
  }

  private async handIn(messageId: string, extra: string | undefined): Promise<void> {
    const response = await this.done(HANDED, extra ? EXTRAS[extra] : {});
    this.play(this.reply(messageId, response));
  }

  private done(text: string, extras: object = {}): Promise<string> {
    const report = join(mkdtempSync(join(tmpdir(), 'rucher-hand-in-')), 'report.md');
    writeFileSync(report, text);
    // Something to apply, when the agent has a worktree of its own.
    if (existsSync(join(this.opts.cwd, '.git'))) {
      writeFileSync(join(this.opts.cwd, `cart-${randomUUID().slice(0, 8)}.ts`), 'export {};\n');
    }
    return callTool(this.opts, 'agent_done', { name: this.name(), report_path: report, ...extras });
  }

  private ask(messageId: string, question: string): Promise<void> {
    const id = randomUUID();
    const input = {
      questions: question.split(' | ').map((question) => {
        const multiSelect = question.startsWith('*');
        return {
          question: multiSelect ? question.slice(1) : question,
          header: 'Choice',
          options: [
            { label: 'Redis', description: 'already deployed' },
            { label: 'Memory', description: 'lost on restart' },
          ],
          multiSelect,
        };
      }),
    };
    const tool = {
      id: `tool-${id}`,
      name: 'AskUserQuestion',
      line: 'uses AskUserQuestion',
      category: 'other' as const,
      raw: input,
    };
    this.output.push({ type: 'tool', ...tool, status: 'started' });
    this.pending.set(id, (allow, answers) => {
      const answer = Object.values(answers ?? {})
        .flat()
        .join(', ');
      this.output.push({
        type: 'tool',
        ...tool,
        raw: null,
        status: allow ? 'done' : 'failed',
        output: answer ?? 'no answer',
      });
      this.play(this.reply(messageId, answer ? `You chose ${answer}.` : 'No answer: I hold off.'));
    });
    this.output.push({ type: 'activity', activity: 'waiting' });
    this.output.push({
      type: 'permission',
      id,
      tool: tool.name,
      line: tool.line,
      category: tool.category,
      raw: input,
      toolCallId: tool.id,
      question: {
        questions: input.questions.map(({ question: text, header, options, multiSelect }) => ({
          text,
          header,
          options,
          multiSelect,
        })),
      },
    });
    return Promise.resolve();
  }

  private reply(
    messageId: string,
    text: string,
    tokens = Math.min(30_000 * (this.transcript.length + 1), 390_000),
    window = 400_000,
  ): Step[] {
    const words = text.split(/(?<= )/);
    return [
      ...words.map((word) => ({
        wait: this.stepMs / 2,
        event: { type: 'delta', messageId, text: word } as RunnerEvent,
      })),
      { wait: 0, event: { type: 'message', messageId, role: 'assistant', text } },
      {
        wait: 0,
        run: () =>
          void this.transcript.push({
            at: new Date().toISOString(),
            id: messageId,
            role: 'assistant',
            text,
          }),
      },
      {
        wait: 0,
        event: {
          type: 'context',
          tokens,
          compactAt: window - 33_000,
          window,
          autoCompact: true,
        },
      },
      { wait: 0, run: () => this.turnEnds('done') },
    ];
  }

  private compaction(): Step[] {
    const id = randomUUID();
    return [
      { wait: 0, event: { type: 'compacting', active: true } },
      { wait: this.stepMs * 10, event: { type: 'compacting', active: false } },
      {
        wait: 0,
        run: () =>
          void this.transcript.push({
            at: new Date().toISOString(),
            id,
            role: 'user',
            kind: 'event',
            text: 'Compacted (manual): 180k → 25k tokens',
          }),
      },
      {
        wait: 0,
        event: { type: 'compacted', id, trigger: 'manual', preTokens: 180_000, postTokens: 25_000 },
      },
      {
        wait: 0,
        event: {
          type: 'context',
          tokens: 25_000,
          compactAt: 367_000,
          window: 400_000,
          autoCompact: true,
        },
      },
      { wait: 0, run: () => this.turnEnds('done') },
    ];
  }

  private tell(event: RunnerEvent): void {
    if (event.type === 'turn-end') this.turnEnds(event.reason);
    else this.output.push(event);
  }

  private play(steps: Step[]): void {
    const [step, ...rest] = steps;
    if (!step) return;
    const next = () => {
      const running = 'event' in step ? this.tell(step.event) : step.run();
      if (running instanceof Promise) void running.then(() => this.play(rest));
      else this.play(rest);
    };
    if (step.wait === 0) return next();
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      next();
    }, step.wait);
    this.timers.add(timer);
  }

  resolvePermission(
    id: string,
    allow: boolean,
    _reason?: string,
    answers?: Record<string, string | string[]>,
    _scope?: 'once' | 'session',
  ): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    this.pending.delete(id);
    this.output.push({ type: 'activity', activity: 'working' });
    resolve(allow, answers);
    return true;
  }

  interrupt(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const id of this.pending.keys()) this.output.push({ type: 'permission-cancelled', id });
    this.pending.clear();
    if (this.busy) this.turnEnds('interrupted');
    return Promise.resolve();
  }

  commands(): Promise<HarnessCommand[]> {
    return Promise.resolve([
      { name: 'usage', description: "Show the plan's usage", aliases: ['cost'] },
      { name: 'code-review', description: 'Review the current diff', args: '[<target>]' },
      { name: 'shop:release', description: 'Prepare a release of the shop' },
    ]);
  }

  compact(focus?: string): Promise<void> {
    return this.send({ text: focus ? `/compact ${focus}` : '/compact' });
  }

  close(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    for (const id of this.pending.keys()) this.output.push({ type: 'permission-cancelled', id });
    this.pending.clear();
    this.output.close();
    return Promise.resolve();
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }
}

export function scriptedHarness(options: ScriptOptions = {}): Harness {
  const transcripts = options.transcripts ?? new Map();
  const stepMs = options.stepMs ?? 0;
  const make = (opts: StartOpts, resumed?: string) =>
    new ScriptedRunner(
      resumed ?? opts.sessionId ?? randomUUID(),
      stepMs,
      transcripts,
      opts,
      options.script,
    );
  return {
    id: 'claude-code',
    capabilities: {
      fork: options.script !== undefined,
      resume: true,
      steer: 'full',
      permission: 'callback',
      permissionModes: ['default', 'auto'],
      worktree: 'rucher',
      recovery: ['resume', 'fork'],
      multiRoot: true,
      writeFence: true,
      subagents: false,
      images: true,
      promptSuggestions: true,
      cost: false,
      compact: true,
      reasoning: true,
      delivery: true,
      setCompactAt: false,
      effort: () => [],
    },
    clearCommands: ['clear'],
    givesSessionState: true,
    models: () =>
      Promise.resolve(
        (options.models ?? ['scripted']).map((id, at) => ({ id, default: at === 0 })),
      ),
    start: (opts) => make(opts),
    resume: (id, opts) => make(opts, id),
    ...(options.script ? { fork: (_parent: string, opts: StartOpts) => make(opts) } : {}),
  };
}

export function scriptedHistory(transcripts: Transcripts) {
  return (
    session: string,
    _cwd: string,
    query: { limit: number; afterMax?: number; before?: string; after?: string },
  ): Promise<{
    messages: (TranscriptEntry & { context: string[] })[];
    start: number;
    total: number;
  }> => {
    const entries = transcripts.get(session) ?? [];
    const total = entries.length;
    const cursor = entries.findIndex((entry) => entry.id === (query.before ?? query.after));
    const end = query.before !== undefined && cursor >= 0 ? cursor : total;
    const begin =
      query.after !== undefined && cursor >= 0 ? cursor + 1 : Math.max(0, end - query.limit);
    const messages = entries.slice(
      begin,
      query.after !== undefined ? begin + (query.afterMax ?? query.limit) : end,
    );
    return Promise.resolve({
      messages: messages.map((message) => ({
        ...message,
        text: message.text.replace(CONTEXT, ''),
        context: CONTEXT.exec(message.text)?.[1]!.split('\n') ?? [],
      })),
      start: begin,
      total,
    });
  };
}
