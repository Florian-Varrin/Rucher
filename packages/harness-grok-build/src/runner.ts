import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AsyncQueue, compactedLabel, withoutSessionEnv } from '@rucher/core';
import {
  type Effort,
  imageMark,
  RucherError,
  type Runner,
  type RunnerEvent,
  type RunnerInput,
  type StartOpts,
  type LiveUsage,
  type ContextGauge,
} from '@rucher/protocol';
import { mkdir, PROCESS_MARK } from '@rucher/system';
import { startWorker, type Worker, type WorkerHost } from './child.ts';
import { type Conversations, Recorder, userEntry } from './conversation.ts';
import type { Failure, FromWorker, Outgoing } from './ipc.ts';
import { Translator } from './translate.ts';

export interface RunnerHost extends WorkerHost {
  env: NodeJS.ProcessEnv;
  // Rucher's folder for what Grok writes and for the conversations' records.
  directory: string;
  // The folder an agent starts in, holding what Grok reads there.
  startFolder(opts: StartOpts): string;
  // The conversation's process has started, carrying `PROCESS_MARK=mark` for all it starts.
  processStarted?(session: string, agent: number | undefined, pid: number, mark: string): void;
}

// The keys that win over the stored login; only their presence is looked at.
const ENV_KEYS = [
  'GROK_BUILD_API_KEY',
  'CURSOR_API_KEY',
  'CURSOR_API_KEY_FILE',
  'CURSOR_SERVICE_ACCOUNT_KEY',
];

const PERMISSION_MODES = ['default', 'auto'];

export function failureReason(failure: Failure, env: NodeJS.ProcessEnv): string {
  const set = ENV_KEYS.find((name) => env[name]);
  switch (failure.kind) {
    case 'missing':
      return 'Grok Build is not installed: the @cursor/sdk package is missing';
    case 'logged-out':
      return 'Grok Build is not connected, or its login expired: set GROK_BUILD_API_KEY or CURSOR_API_KEY';
    case 'auth':
      return set
        ? `Grok refused the key of ${set}, which wins over any stored login: ${failure.message}`
        : `Grok Build is not connected, or its login expired: set GROK_BUILD_API_KEY or CURSOR_API_KEY. ${failure.message}`;
    default:
      return failure.message;
  }
}

export function workerEnv(host: RunnerHost, added?: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...withoutSessionEnv(host.env),
    ...added,
    // Transcripts and command output go there rather than to ~/.cursor.
    CURSOR_DATA_DIR: host.directory,
  };
}

interface Pending {
  input?: RunnerInput;
  // Grok has the message.
  started?: boolean;
  // Sent to take up the cut turn, and whether that turn goes on.
  cut?: boolean;
  takenUp?: boolean;
  // shown: told as running. done: told as over.
  compaction?: { shown: boolean; done: boolean };
}

// Each image's label is in the text, for the model to tie them.
function outgoing(input: RunnerInput): Outgoing {
  const images = input.images ?? [];
  const marks = images
    .map((image, index) => imageMark(image.number ?? index + 1))
    .filter((mark) => !input.text.includes(mark));
  return {
    text: [...marks, input.text].join('\n'),
    images: images.map(({ mediaType, data }) => ({ mediaType, data })),
  };
}

export class GrokBuildRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly worker: Worker;
  private readonly translator = new Translator();
  private readonly recorder: Recorder;
  // What was sent and has no end yet, in order.
  private readonly pending = new Map<number, Pending>();
  private readonly steering = new Map<number, (outcome: 'delivered' | 'requeue') => void>();
  // Messages the running turn took and the model has not read.
  private steered: RunnerInput[] = [];
  private seq = 0;
  private agentId: string;
  private resolveRef: ((id: string) => void) | undefined;
  private window: number | undefined;
  private effort: Effort | undefined;
  private cut: boolean;
  // The turn an interrupt stops.
  private interrupted: number | undefined;
  private closing = false;
  // Messages an interrupt stopped before Grok had them.
  private held: RunnerInput[];

  constructor(
    private readonly host: RunnerHost,
    private readonly opts: StartOpts,
    private readonly conversations: Conversations,
    resume?: string,
  ) {
    if (!PERMISSION_MODES.includes(opts.permissionMode)) {
      throw new RucherError(
        'CONFIG_INVALID',
        `Grok Build has no permission mode "${opts.permissionMode}"`,
      );
    }
    // Chosen here so that its store folder is its own: the SDK's store locks one process only.
    this.agentId = resume ?? `agent-${randomUUID()}`;
    this.id = resume ?? opts.sessionId ?? randomUUID();
    this.harnessRef = resume
      ? Promise.resolve(resume)
      : new Promise((resolve) => {
          this.resolveRef = resolve;
        });
    this.cut = resume !== undefined && conversations.cut(resume);
    this.held = resume === undefined ? [] : conversations.held(resume);
    this.recorder = new Recorder((entry) => this.write({ entry }));
    mkdir(host.directory, { recursive: true });
    // Before the process: a folder that cannot be made must leave none behind.
    const folder = host.startFolder(opts);
    const mark = randomUUID();
    this.worker = startWorker(
      host,
      { ...workerEnv(host, opts.env), [PROCESS_MARK]: mark },
      { message: (message) => this.receive(message), exit: (reason) => this.exited(reason) },
    );
    if (this.worker.pid !== undefined) {
      host.processStarted?.(opts.agent?.session ?? this.id, opts.agent?.id, this.worker.pid, mark);
    }
    this.worker.send({
      type: 'open',
      agentId: this.agentId,
      resume: resume !== undefined,
      held: this.held.map(outgoing),
      config: {
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
        autoReview: opts.permissionMode === 'auto',
        readOnly: opts.access === 'read-only',
        cwd: folder,
        dirs: opts.dirs,
        mcp: opts.mcp,
        store: join(host.directory, 'store', this.agentId),
      },
    });
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }

  send(input: RunnerInput): Promise<void> {
    if (this.output.isClosed) {
      return Promise.reject(new RucherError('HARNESS_UNAVAILABLE', 'Grok Build has stopped'));
    }
    this.output.push({ type: 'activity', activity: 'working' });
    const seq = ++this.seq;
    const lost = this.cut ? this.conversations.unfinished(this.agentId) : undefined;
    this.pending.set(seq, { input, cut: this.cut });
    this.worker.send({
      type: 'send',
      seq,
      ...outgoing(input),
      ...(this.effort ? { effort: this.effort } : {}),
      cut: this.cut,
      ...(lost === undefined ? {} : { lost }),
    });
    this.cut = false;
    return Promise.resolve();
  }

  steer(input: RunnerInput): Promise<'delivered' | 'requeue'> {
    // Grok steers text only, and only a turn under way.
    const running = [...this.pending.values()].some((pending) => pending.input);
    if (input.images?.length || !running || this.output.isClosed) {
      return Promise.resolve('requeue');
    }
    const seq = ++this.seq;
    this.steered.push(input);
    return new Promise((resolve) => {
      this.steering.set(seq, (outcome) => {
        if (outcome === 'requeue') this.steered = this.steered.filter((one) => one !== input);
        resolve(outcome);
      });
      this.worker.send({ type: 'steer', seq, text: input.text });
    });
  }

  compact(): Promise<void> {
    if (this.output.isClosed) return Promise.resolve();
    const seq = ++this.seq;
    // Behind a turn, it shows once it runs.
    const shown = this.pending.size === 0;
    this.pending.set(seq, { compaction: { shown, done: false } });
    this.output.push({ type: 'activity', activity: 'working' });
    if (shown) this.output.push({ type: 'compacting', active: true });
    this.worker.send({ type: 'compact', seq });
    return Promise.resolve();
  }

  interrupt(): Promise<void> {
    const [running] = this.pending.keys();
    if (running !== undefined) {
      this.interrupted = running;
      this.worker.send({ type: 'cancel', seq: running });
    }
    return Promise.resolve();
  }

  setEffort(effort: Effort): Promise<void> {
    this.effort = effort;
    return Promise.resolve();
  }

  readUsage(): Promise<LiveUsage> {
    const context = this.gauge();
    return Promise.resolve({
      ...(context ? { context } : {}),
      turnTokens: this.translator.turnTokens(),
    });
  }

  // Permissions are not asked yet.
  resolvePermission(): boolean {
    return false;
  }

  // A turn under way is left cut, to be taken up again.
  async close(): Promise<void> {
    this.closing = true;
    this.settleSteers();
    await this.worker.close();
    this.output.close();
  }

  private gauge(): ContextGauge | undefined {
    const tokens = this.translator.contextTokens;
    if (tokens === undefined) return undefined;
    const { compactAt } = this.opts;
    return {
      tokens,
      ...(compactAt ? { compactAt } : {}),
      ...(this.window ? { window: this.window } : {}),
      autoCompact: true,
    };
  }

  private write(line: Parameters<Conversations['append']>[1]): void {
    this.conversations.append(this.agentId, line);
  }

  private emit(events: RunnerEvent[]): void {
    for (const event of events) {
      this.recorder.record(event, () => this.translator.messageId);
      this.output.push(event);
    }
  }

  // The model reads this message now.
  private read(input: RunnerInput): void {
    this.emit(this.translator.written());
    const id = input.id ?? randomUUID();
    const images = input.images?.map((image, index) => image.number ?? index + 1);
    this.write({
      entry: userEntry(input, id, new Date().toISOString()),
      sent: input.text,
      ...(images?.length ? { images } : {}),
    });
    if (input.id) this.output.push({ type: 'delivered', id: input.id });
  }

  private receive(message: FromWorker): void {
    // What a closing worker still says must not end the turn it leaves cut.
    if (this.closing) return;
    switch (message.type) {
      case 'opened':
        this.agentId = message.agentId;
        this.window = message.window;
        this.resolveRef?.(message.agentId);
        this.output.push({
          type: 'run',
          model: message.model,
          ...(message.effort ? { effort: message.effort } : {}),
          permissionMode: this.opts.permissionMode,
        });
        return;
      case 'taken-up': {
        const pending = this.pending.get(message.seq);
        if (pending) pending.takenUp = true;
        return;
      }
      case 'started': {
        const pending = this.pending.get(message.seq);
        if (!pending?.input) return;
        pending.started = true;
        this.write({ turn: 'open' });
        this.readHeld();
        this.read(pending.input);
        return;
      }
      case 'update': {
        const { update } = message;
        if (update.type === 'user-message-appended') {
          const input = this.steered.find((one) => one.text === update.userMessage?.text);
          if (!input) return;
          this.steered = this.steered.filter((one) => one !== input);
          this.read(input);
        } else if (update.type === 'summary-started') {
          this.output.push({ type: 'compacting', active: true });
        } else if (update.type === 'summary-completed') {
          this.compacted('auto', update.failed === true);
        } else this.emit(this.translator.update(update));
        return;
      }
      case 'summary':
        if (message.status === 'running') this.compacting();
        else this.compacted('manual', message.status === 'error');
        return;
      case 'steered':
        this.steering.get(message.seq)?.(message.outcome);
        this.steering.delete(message.seq);
        return;
      case 'finished':
        this.finished(message.seq, message.status, message.failure);
        return;
      case 'failed':
        this.abandon(message.failure);
        return;
      default:
        return;
    }
  }

  private readHeld(): void {
    if (this.held.length === 0) return;
    for (const input of this.held) this.read(input);
    this.held = [];
    this.write({ held: [] });
  }

  // The conversation never opened, and never will: the runner ends.
  private abandon(failure: Failure): void {
    if (this.pending.size > 0) this.fail(failure);
    else this.output.push({ type: 'error', message: failureReason(failure, this.host.env) });
    this.pending.clear();
    this.settleSteers();
    this.closing = true;
    this.output.close();
    void this.worker.close();
  }

  // The compaction under way is the first thing pending.
  private running(): Pending['compaction'] {
    return this.pending.values().next().value?.compaction;
  }

  private compacting(): void {
    const compaction = this.running();
    if (!compaction || compaction.shown) return;
    compaction.shown = true;
    this.output.push({ type: 'compacting', active: true });
  }

  private compacted(trigger: 'manual' | 'auto', failed: boolean): void {
    const asked = this.running();
    if (trigger === 'manual' && asked) asked.done = true;
    this.output.push({
      type: 'compacting',
      active: false,
      ...(failed ? { error: 'Grok could not summarize the conversation' } : {}),
    });
    if (failed) return;
    const id = randomUUID();
    const preTokens = this.translator.contextTokens;
    const compaction = { trigger, ...(preTokens === undefined ? {} : { preTokens }) };
    this.write({
      entry: {
        id,
        role: 'user',
        kind: 'event',
        text: compactedLabel(compaction),
        context: [],
        at: new Date().toISOString(),
      },
    });
    this.translator.forgetContext();
    this.output.push({ type: 'compacted', id, ...compaction });
  }

  private finished(seq: number, status: string, failure: Failure | undefined): void {
    const pending = this.pending.get(seq);
    if (!pending) return;
    this.pending.delete(seq);
    const interrupted = status === 'cancelled' || this.interrupted === seq;
    if (this.interrupted === seq) this.interrupted = undefined;
    const { input, compaction, started, takenUp } = pending;
    if (input && !started) {
      if (status === 'cancelled') {
        this.held.push(input);
        this.write({ held: this.held });
      }
      if (pending.cut && !takenUp) this.cut = true;
    }
    // A send that failed: unread, the server would wait for it for ever.
    if (input && !started && status === 'error') this.read(input);
    // A compaction that ended with no word of it.
    if (compaction && !compaction.done && (compaction.shown || failure)) {
      this.output.push({
        type: 'compacting',
        active: false,
        ...(failure ? { error: failureReason(failure, this.host.env) } : {}),
      });
    }
    // What the turn took without saying when it was read.
    if (status === 'finished') for (const input of this.steered) this.read(input);
    this.steered = [];
    this.emit(this.translator.end());
    this.recorder.clear();
    // A message that never reached Grok leaves an earlier cut turn as it was.
    if (started || takenUp || (input && !pending.cut)) this.write({ turn: 'closed' });
    const context = this.gauge();
    if (context) this.output.push({ type: 'context', ...context });
    if (interrupted) {
      this.write({
        entry: {
          id: randomUUID(),
          role: 'user',
          kind: 'event',
          text: 'Interrupted',
          context: [],
          at: new Date().toISOString(),
        },
      });
      this.output.push({ type: 'turn-end', reason: 'interrupted' });
    } else if (status === 'error') {
      this.fail(failure ?? { kind: 'other', message: 'the run failed' });
    } else this.output.push({ type: 'turn-end', reason: 'done' });
  }

  private fail(failure: Failure): void {
    if (failure.kind === 'rate-limit') {
      this.output.push({
        type: 'out-of-tokens',
        ...(failure.until ? { until: failure.until } : {}),
      });
    }
    this.output.push({ type: 'error', message: failureReason(failure, this.host.env) });
    this.output.push({ type: 'turn-end', reason: 'failed' });
  }

  private settleSteers(): void {
    for (const settle of this.steering.values()) settle('requeue');
    this.steering.clear();
  }

  private exited(reason: string): void {
    this.settleSteers();
    if (this.closing) return;
    if (this.pending.size > 0) {
      // The turn stays open in the record: it was cut.
      this.emit(this.translator.end());
      this.fail({ kind: 'other', message: `Grok Build stopped (${reason})` });
      this.pending.clear();
    }
    this.output.close();
  }
}
