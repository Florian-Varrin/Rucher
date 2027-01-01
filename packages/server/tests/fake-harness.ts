import { randomUUID } from 'node:crypto';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { AsyncQueue } from '@rucher/core';
import type {
  PermissionScope,
  ContextGauge,
  Effort,
  Harness,
  HarnessCommand,
  LiveUsage,
  Runner,
  RunnerEvent,
  RunnerInput,
  StartOpts,
} from '@rucher/protocol';

// Echoes each message, asks a permission for a text that starts with "ask " (Bash) or for
// `use <tool> <json input>`, and fails the turn for one that starts with "fail ". A scripted agent: each line `call <tool> <json arguments>`
// calls that Carnet tool over the runner's MCP URL with its token, then the turn replies with the
// tool results.
export class FakeRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  readonly sent: RunnerInput[] = [];
  // Keeps the messages sent with an id, as a harness does during a turn, until read() takes one.
  holding = false;
  readonly unread: RunnerInput[] = [];
  effort: Effort | undefined;
  closed = false;
  keptProcesses: boolean | undefined;
  // Holds close() open, which then emits a late event as a real runner may.
  closeGate: Promise<void> | undefined;
  // The process died before it sent anything.
  died: Error | undefined;
  // Set while its process starts: a message is queued and reported at work, as the Claude adapter
  // does, and nothing else is said until boot().
  booting: RunnerInput[] | undefined;
  // As the Claude adapter tells it: an error, then a failed turn.
  deathReported = false;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly pending = new Map<string, (allow: boolean) => void>();
  // The answers each allowed permission handed back, by permission id.
  readonly answers = new Map<string, Record<string, string | string[]>>();
  readonly scopes = new Map<string, PermissionScope>();
  // Reported before each turn's end, as a harness that reads its context does.
  gauge: ContextGauge | undefined;
  // What a read mid-turn finds.
  live: LiveUsage | undefined;

  // Tells of each call only once it is made.
  toldLate = false;
  // Gives up on a call after it, as a client with a time limit does.
  callTimeoutMs: number | undefined;

  private mcp: Promise<McpClient> | undefined;
  private script: Promise<void> = Promise.resolve();

  constructor(
    readonly opts: StartOpts,
    readonly resumed: string | undefined,
    readonly forkedFrom?: string,
  ) {
    this.id = resumed ?? opts.sessionId ?? randomUUID();
    this.harnessRef = Promise.resolve(this.id);
    this.effort = opts.effort;
    const push = this.output.push.bind(this.output);
    this.output.push = (event) => {
      if (event.type === 'activity') this.turnOpen = true;
      if (event.type === 'turn-end') this.turnOpen = false;
      push(event);
    };
  }

  // As the Claude adapter tells a limit that refused the turn under way.
  outOfTokens(limit: { until?: string; models?: string[] } = {}): void {
    // The refusal comes as a message the harness writes itself.
    this.output.push({
      type: 'message',
      messageId: randomUUID(),
      role: 'assistant',
      text: "You've hit your limit",
      synthetic: true,
    });
    this.output.push({ type: 'out-of-tokens', ...limit });
    this.output.push({ type: 'error', message: "You've hit your limit" });
    this.output.push({ type: 'turn-end', reason: 'failed' });
  }

  // An event the harness sends on its own, outside any turn.
  report(event: RunnerEvent): void {
    this.output.push(event);
  }

  // The model reads the oldest message kept: within the running turn, or as the next one's prompt.
  async read(as: 'mid-turn' | 'prompt'): Promise<void> {
    const input = this.unread.shift()!;
    if (as === 'prompt') return this.take(input);
    this.output.push({ type: 'delivered', id: input.id! });
  }

  // What the harness lists; undefined when it does not answer.
  listed: HarnessCommand[] | undefined;

  // What the listing waits for, as a process not yet up does.
  up: Promise<void> | undefined;

  async commands(): Promise<HarnessCommand[] | undefined> {
    await this.up;
    return this.listed;
  }

  // What steer() answers; requeue keeps the message out of the turn.
  steering: 'delivered' | 'requeue' = 'delivered';

  async steer(input: RunnerInput): Promise<'delivered' | 'requeue'> {
    if (this.steering === 'delivered') await this.send(input);
    return this.steering;
  }

  withdraw(id: string): Promise<boolean> {
    for (const queue of [this.unread, this.after]) {
      const index = queue.findIndex((input) => input.id === id);
      if (index < 0) continue;
      queue.splice(index, 1);
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  async send(input: RunnerInput): Promise<void> {
    this.sent.push(input);
    if (this.booting) {
      this.booting.push(input);
      this.output.push({ type: 'activity', activity: 'working' });
      return;
    }
    if (this.compaction === 'running') {
      this.after.push(input);
      this.output.push({ type: 'activity', activity: 'working' });
      return;
    }
    if (this.holding && input.id !== undefined) {
      this.unread.push(input);
      return;
    }
    return this.take(input);
  }

  // A first message opens a turn that reports nothing yet, its `activity` event included.
  mute = false;

  // The process answers, or dies with `failure`.
  async boot(failure?: string): Promise<void> {
    const queued = this.booting ?? [];
    this.booting = undefined;
    if (failure === undefined) {
      for (const input of queued) await this.take(input);
      return;
    }
    this.output.push({ type: 'error', message: failure });
    this.output.push({ type: 'turn-end', reason: 'failed' });
    this.output.close();
  }

  private async take(input: RunnerInput): Promise<void> {
    if (this.mute && input.id === undefined) return;
    this.taken.push(input);
    this.output.push({ type: 'activity', activity: 'working' });
    if (input.id !== undefined) this.output.push({ type: 'delivered', id: input.id });
    // What the supervisor wrote: the server's own context block is not part of the script.
    const text = input.text.replace(/^<rucher-context>[\s\S]*?<\/rucher-context>\s*/, '');
    // Each line of "queue" asks its own permission in the same turn.
    if (text.startsWith('queue\n')) {
      for (const line of text.split('\n').slice(1)) await this.send({ text: line });
      return;
    }
    const use = /^use (\S+)\s*(.*)$/s.exec(text);
    if (text.startsWith('ask ') || use) {
      const id = randomUUID();
      const allowed = new Promise<boolean>((resolve) => this.pending.set(id, resolve));
      this.output.push({ type: 'activity', activity: 'waiting' });
      const tool = use ? use[1]! : 'Bash';
      const args = use ? (JSON.parse(use[2] || '{}') as unknown) : { command: text };
      const asked = (args as { questions?: Record<string, unknown>[] }).questions;
      this.output.push({
        type: 'permission',
        id,
        tool,
        line: use ? `uses ${tool}` : `runs \`${text}\``,
        category: use ? 'other' : 'run',
        raw: args,
        toolCallId: `call-${id}`,
        ...(tool === 'AskUserQuestion' && asked
          ? {
              question: {
                questions: asked.map((item) => ({
                  text: String(item.question),
                  header: typeof item.header === 'string' ? item.header : '',
                  options: (item.options as { label: string }[] | undefined) ?? [],
                  multiSelect: item.multiSelect === true,
                })),
              },
            }
          : {}),
        ...(use ? {} : { cause: 'mode' as const, sessionGrants: ['Bash(pnpm add:*)'] }),
      });
      void allowed.then((allow) => this.reply(allow ? 'allowed' : 'denied'));
      return;
    }
    // A turn that stays under way until the test ends it.
    if (text === 'open') return;
    // What a wake quotes is no script either.
    const script = text.startsWith('<rucher-wake') ? '' : text;
    const calls = script.split('\n').filter((line) => line.startsWith('call '));
    if (calls.length > 0) {
      // A line `stay` leaves the turn under way after its calls.
      const stay = script.split('\n').includes('stay');
      this.script = this.script.then(() => this.run(calls, stay));
      return this.script;
    }
    if (text.startsWith('fail ')) {
      this.output.push({ type: 'turn-end', reason: 'failed' });
      this.compaction = undefined;
      return;
    }
    this.reply(`echo: ${input.text}`);
  }

  private connect(): Promise<McpClient> {
    this.mcp ??= (async () => {
      const client = new McpClient({ name: 'fake-agent', version: '0.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(this.opts.mcp.url), {
          requestInit: { headers: { Authorization: `Bearer ${this.opts.mcp.token}` } },
        }),
      );
      return client;
    })();
    return this.mcp;
  }

  private async run(calls: string[], stay = false): Promise<void> {
    const results: string[] = [];
    for (const line of calls) {
      const [, name = '', json] = /^call (\S+)\s*(.*)$/.exec(line) ?? [];
      const args = json ? (JSON.parse(json) as Record<string, unknown>) : {};
      const id = randomUUID();
      const told = () =>
        this.output.push({
          type: 'tool',
          id,
          name,
          line: `uses ${name}`,
          category: 'other',
          raw: args,
          status: 'started',
        });
      if (!this.toldLate) told();
      try {
        const client = await this.connect();
        const late = this.toldLate ? setTimeout(told, 100) : undefined;
        const result = await client
          .callTool(
            { name, arguments: args, _meta: { 'claudecode/toolUseId': id } },
            this.callTimeoutMs === undefined ? undefined : { timeout: this.callTimeoutMs },
          )
          .finally(() => clearTimeout(late));
        const text = (result.content as { type: string; text?: string }[])
          .map((block) => block.text ?? '')
          .join('');
        const failed = result.isError === true;
        this.output.push({
          type: 'tool',
          id,
          name,
          line: `uses ${name}`,
          category: 'other',
          raw: null,
          status: failed ? 'failed' : 'done',
          output: text,
        });
        results.push(failed ? `${name} failed: ${text}` : text);
      } catch (error) {
        const message = (error as Error).message;
        this.output.push({
          type: 'tool',
          id,
          name,
          line: `uses ${name}`,
          category: 'other',
          raw: null,
          status: 'failed',
          output: message,
        });
        results.push(`${name} failed: ${message}`);
      }
    }
    // A model reads a call it gave up on well before it ends its turn.
    if (this.callTimeoutMs !== undefined) await new Promise((resolve) => setTimeout(resolve, 200));
    if (!stay) this.reply(results.join('\n'));
  }

  private reply(text: string): void {
    const messageId = randomUUID();
    this.output.push({ type: 'reasoning', messageId, text: 'thinking' });
    this.output.push({ type: 'delta', messageId, text });
    this.output.push({ type: 'message', messageId, role: 'assistant', text });
    if (this.gauge) this.output.push({ type: 'context', ...this.gauge });
    this.output.push({ type: 'usage', inputTokens: 1, outputTokens: 1, ...this.turnUsage });
    this.output.push({ type: 'turn-end', reason: 'done' });
    if (this.compaction === 'asked') this.compaction = 'running';
  }

  resolvePermission(
    id: string,
    allow: boolean,
    _reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    this.pending.delete(id);
    if (allow && answers) this.answers.set(id, answers);
    this.output.push({ type: 'activity', activity: 'working' });
    if (scope) this.scopes.set(id, scope);
    resolve(allow);
    return true;
  }

  interrupt(): Promise<void> {
    for (const id of this.pending.keys()) {
      this.pending.delete(id);
      this.output.push({ type: 'permission-cancelled', id });
    }
    this.output.push({ type: 'turn-end', reason: 'interrupted' });
    return Promise.resolve();
  }

  // Takes a compaction as Claude Code does one asked during a turn: it starts as that turn ends and
  // runs until compactDone(), and what is sent meanwhile is read after it.
  compactHeld = false;
  compactions = 0;
  private compaction: 'asked' | 'running' | undefined;
  private turnOpen = false;
  // What its model has read, in order.
  readonly taken: RunnerInput[] = [];
  private readonly after: RunnerInput[] = [];

  // Its process ends by itself.
  die(): void {
    this.output.close();
  }

  // Unreported as Claude Code may leave one it refused: its turn ends and nothing else.
  async compactDone(reported: 'compacted' | 'unreported' = 'compacted'): Promise<void> {
    this.compaction = undefined;
    if (reported === 'compacted') {
      this.output.push({ type: 'compacted', id: randomUUID(), trigger: 'manual' });
    }
    this.output.push({ type: 'turn-end', reason: 'done' });
    for (const input of this.after.splice(0)) await this.take(input);
  }

  async compactFails(error: string): Promise<void> {
    this.compaction = undefined;
    this.output.push({ type: 'compacting', active: false, error });
    this.output.push({ type: 'turn-end', reason: 'failed' });
    for (const input of this.after.splice(0)) await this.take(input);
  }

  compact(focus?: string): Promise<void> {
    this.compactions++;
    if (this.compactHeld) {
      this.compaction = this.turnOpen ? 'asked' : 'running';
      this.output.push({ type: 'activity', activity: 'working' });
      if (this.compaction === 'running') this.output.push({ type: 'compacting', active: true });
      return Promise.resolve();
    }
    return this.send({ text: focus ? `/compact ${focus}` : '/compact' });
  }

  async close(options?: { keepProcesses?: boolean }): Promise<void> {
    this.keptProcesses = options?.keepProcesses;
    for (const id of this.pending.keys()) {
      this.pending.delete(id);
      this.output.push({ type: 'permission-cancelled', id });
    }
    this.closed = true;
    const mcp = this.mcp;
    this.mcp = undefined;
    if (mcp) await (await mcp.catch(() => undefined))?.close();
    if (this.closeGate) {
      this.output.push({ type: 'activity', activity: 'working' });
      await this.closeGate;
    }
    this.output.close();
  }

  // Holds readUsage() open.
  usageGate: Promise<void> | undefined;
  // What the turns' usage says beyond their counts.
  turnUsage: {
    cacheReadTokens?: number;
    firstContextTokens?: number;
    lastContextTokens?: number;
  } = {};

  async readUsage(): Promise<LiveUsage> {
    await this.usageGate;
    return this.live ?? (this.gauge ? { turnTokens: 0, context: this.gauge } : { turnTokens: 0 });
  }

  events(): AsyncIterable<RunnerEvent> {
    const died = this.died;
    if (!died) return this.output;
    const reported = this.deathReported;
    return (async function* () {
      if (!reported) throw died;
      yield { type: 'error', message: died.message } as const;
      yield { type: 'turn-end', reason: 'failed' } as const;
    })();
  }
}

type FakeHarness = Harness & {
  runners: FakeRunner[];
  startError?: Error | undefined;
  streamError?: Error | undefined;
  deathReported?: boolean;
  mute?: boolean;
  // Each new agent runner waits for boot().
  slowBoot?: boolean;
  // Each new agent runner keeps its messages until read().
  holdAgents?: boolean;
  // The same for each new main.
  holdMains?: boolean;
  // What each new runner's reads find.
  live?: LiveUsage;
  usageGate?: Promise<void> | undefined;
  // The highest image number each conversation's record holds.
  recordedImages?: Record<string, number>;
  // Mains still starting: what they are sent is held, unread.
  bootsSlowly?: boolean;
  // What each new main waits for before it answers.
  mainsUp?: Promise<void>;
};

export function fakeHarness(): FakeHarness {
  const runners: FakeRunner[] = [];
  const make = (opts: StartOpts, resumed?: string, forkedFrom?: string) => {
    if (harness.startError) throw harness.startError;
    const runner = new FakeRunner(opts, resumed, forkedFrom);
    runner.died = harness.streamError;
    if (harness.slowBoot && opts.agent) runner.booting = [];
    if (harness.bootsSlowly && !opts.agent) runner.booting = [];
    if (opts.agent ? harness.holdAgents : harness.holdMains) runner.holding = true;
    if (!opts.agent) runner.up = harness.mainsUp;
    runner.deathReported = harness.deathReported ?? true;
    runner.live = harness.live;
    runner.mute = harness.mute ?? false;
    runner.usageGate = harness.usageGate;
    runners.push(runner);
    return runner;
  };
  const harness: FakeHarness = {
    id: 'claude-code',
    givesSessionState: true,
    runners,
    capabilities: {
      fork: true,
      resume: true,
      steer: 'full',
      permission: 'callback',
      permissionModes: ['default', 'auto'],
      worktree: 'rucher',
      recovery: ['resume', 'fork'],
      multiRoot: true,
      writeFence: true,
      subagents: false,
      images: false,
      cost: false,
      compact: true,
      reasoning: true,
      delivery: true,
      setCompactAt: false,
      promptSuggestions: true,
      effort: () => ['low', 'medium', 'high'],
    },
    clearCommands: ['clear', 'new'],
    models: () => Promise.resolve([{ id: 'fake', default: true }]),
    start: (opts) => make(opts),
    resume: (id, opts) => make(opts, id),
    fork: (parent, opts) => make(opts, undefined, parent),
    lastImage: (id) => harness.recordedImages?.[id] ?? 0,
  };
  return harness;
}
