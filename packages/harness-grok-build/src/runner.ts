import { randomUUID } from 'node:crypto';
import { delimiter, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absolute, AsyncQueue, compactedLabel, inside, withoutSessionEnv } from '@rucher/core';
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
  type PermissionScope,
} from '@rucher/protocol';
import {
  endMarked,
  mkdir,
  PROCESS_MARK,
  processHeld,
  removeFolderIn,
  strictlyInside,
  temporaryFolder,
  tmpdir,
} from '@rucher/system';
import { startWorker, type Worker, type WorkerHost } from './child.ts';
import {
  type Conversations,
  type HeldInput,
  lastContext,
  Recorder,
  userEntry,
} from './conversation.ts';
import { HOOK_ANSWER_MS, startFolder, startFolders, writeStartFolder } from './folder.ts';
import { passes } from './failure.ts';
import { landing, owns, refusal, subagentRefusal } from './gate.ts';
import type {
  Failure,
  FromWorker,
  HookCall,
  HookVerdict,
  Outgoing,
  ToWorker,
  Update,
} from './ipc.ts';
import { grokBuildDialect } from './dialect.ts';
import { proof, steeredText } from './proof.ts';
import { describeTool } from './tool-line.ts';
import { toolId, Translator } from './translate.ts';

export interface RunnerHost extends WorkerHost {
  env: NodeJS.ProcessEnv;
  // Rucher's folder for what Grok writes and for the conversations' records.
  directory: string;
  hooks: GrokBuildHooks;
  // The network of a sandboxed agent's commands; open when absent.
  sandboxNetwork?: 'allow' | 'deny';
  // The hook command's script, when this package is bundled away from it.
  hookScript?: string;
  // How long the hook command waits for a verdict.
  hookAnswerMs?: number;
  waits?: Partial<Waits>;
}

// How long a worker that no longer answers is waited for.
interface Waits {
  // From the model's end of a turn to the end of its run.
  settleMs: number;
  // From an interrupt to the end of its turn.
  interruptMs: number;
  // Between two pings of a turn at work, MISSED_PINGS of them unanswered in a row.
  pingMs: number;
}

const WAITS: Waits = { settleMs: 300_000, interruptMs: 10_000, pingMs: 30_000 };
const MISSED_PINGS = 10;

type Verdict = { decision: 'deny'; reason: string } | undefined;

// session is the Carnet session; agent is absent for its main.
export interface GrokBuildHooks {
  // Undefined lets the call through to Grok's own permissions. fenced: the guard leaves shell
  // writes to a sandbox.
  preToolUse(call: {
    session: string;
    agent?: number;
    tool: string;
    input: unknown;
    cwd: string;
    roots: string[];
    access: StartOpts['access'];
    fenced: boolean;
  }): Verdict | Promise<Verdict>;
  // What the model reads with the result of the call just made.
  postToolUse?(session: string, agent: number | undefined): string | undefined;
  // The conversation's process has started, carrying `PROCESS_MARK=mark` for all it starts.
  processStarted?(session: string, agent: number | undefined, pid: number, mark: string): void;
}

const NO_SANDBOX =
  'The Grok sandbox cannot run on this computer: Rucher’s guard works alone, and a program that writes outside the worktree by itself is not stopped.';

const UNGUARDED =
  'Grok made a tool call without running Rucher’s guard, so the agent was stopped: its hooks did not run.';

// The calls, as the stream names them, that the guard's hook always sees first. Todo lists run none.
const HOOKED = new Set([
  'shell',
  'edit',
  'delete',
  'read',
  'grep',
  'glob',
  'mcp',
  'task',
  'generateImage',
  'applyAgentDiff',
]);

const OWN_FILES_ONLY =
  'A read-only agent changes its report and notes only: give their exact absolute path, and no link.';

const NOT_SENT =
  'Grok refused this message: it was not sent, nor anything that was waiting to go with it, and will not be sent again.';

interface Asked {
  id: number;
  // What an "allow for the session" would remember: a shell command and where it runs.
  key?: string;
}

type Approval = Extract<FromWorker, { type: 'approve' }>['request'];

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

const hookSocket = (): string =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\rucher-${randomUUID()}`
    : join(temporaryFolder('rucher-hook-'), 's');

export function workerEnv(host: RunnerHost, added?: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...withoutSessionEnv(host.env),
    ...added,
    // Transcripts go there rather than to ~/.cursor, not the SDK's command output.
    CURSOR_DATA_DIR: host.directory,
  };
}

// A steered message the turn holds. before: the first message or call that came after it.
interface Appended {
  proof: (type: string) => boolean;
  id: string;
  before?: string;
}

interface Pending {
  message: Extract<ToWorker, { seq: number }>;
  input?: RunnerInput;
  // Grok has the message.
  started?: boolean;
  // Fed until Grok has saved what the turn was sent: `input`, and what went along.
  unproven?: (type: string) => boolean;
  carried?: HeldInput[];
  lost?: string;
  // Sent to take up the cut turn, and whether that turn goes on.
  cut?: boolean;
  takenUp?: boolean;
  // shown: told as running. done: told as over.
  compaction?: { shown: boolean; done: boolean };
}

function commandOf(input: unknown): string {
  const { command } = (input ?? {}) as { command?: unknown };
  return typeof command === 'string' ? command : '';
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

function imageNumbers(input: RunnerInput): { images?: number[] } {
  const images = input.images?.map((image, index) => image.number ?? index + 1);
  return images?.length ? { images } : {};
}

function sentAs(input: RunnerInput): { sent: string; images?: number[] } {
  return { sent: input.text, ...imageNumbers(input) };
}

export class GrokBuildRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private worker: Worker;
  private readonly waits: Waits;
  private readonly translator = new Translator();
  private readonly recorder: Recorder;
  // What was sent and has no end yet, in order.
  private readonly pending = new Map<number, Pending>();
  private readonly steering = new Map<number, (outcome: 'delivered' | 'requeue') => void>();
  // Messages the running turn took and may still lose.
  private steered: RunnerInput[] = [];
  private readonly appended = new WeakMap<RunnerInput, Appended>();
  // Those Grok has not said it took.
  private readonly unanswered = new Set<RunnerInput>();
  // An agent's messages that must not pass a steered one, in the order sent.
  private readonly waiting: RunnerInput[] = [];
  // Steered ones that need a turn of their own after all, and when each was steered.
  private readonly returned: RunnerInput[] = [];
  private readonly steeredAt = new WeakMap<RunnerInput, number>();
  private seq = 0;
  private agentId: string;
  private resolveRef: ((id: string) => void) | undefined;
  private window: number | undefined;
  private effort: Effort | undefined;
  private cut: boolean;
  // The turn an interrupt stops.
  private interrupted: number | undefined;
  // Set while an interrupted turn, or one the model has ended, has yet to end.
  private interrupting: NodeJS.Timeout | undefined;
  private settling: NodeJS.Timeout | undefined;
  private readonly pinging: NodeJS.Timeout;
  private missed = 0;
  // Whether Grok has the conversation.
  private known: boolean;
  // A stuck worker is being replaced: nothing reaches one, nor comes from one.
  private replacing = false;
  private closing = false;
  // Nothing is sent any more.
  private over = false;
  // Messages stopped before Grok had them.
  private held: HeldInput[];
  private readonly folder: string;
  private readonly folders: string;
  // A session's repositories and run directory. Links are followed now, so a later one moves no
  // fence.
  private readonly repos: string[];
  private readonly runDirectory: string;
  // Rucher's id: a resumed main's own is Grok's.
  private readonly session: string;
  private socket: string;
  private readonly sandbox: boolean;
  private readonly mark = randomUUID();
  // The permissions asked and not answered, by the id of their event.
  private readonly asked = new Map<string, Asked>();
  // The commands the guard is still looking at before they are asked.
  private readonly judging = new Set<number>();
  // The calls the hook has shown, by id.
  private readonly hooked = new Set<string>();
  // The shell's hook has ids of its own: how many times each command was shown and has not ended.
  private readonly shown = new Map<string, number>();
  private readonly ended = new Set<string>();
  // The commands allowed for as long as this runner lives.
  private readonly allowed = new Set<string>();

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
    this.session = opts.agent?.session ?? opts.sessionId ?? this.id;
    this.harnessRef = resume
      ? Promise.resolve(resume)
      : new Promise((resolve) => {
          this.resolveRef = resolve;
        });
    this.cut = resume !== undefined && conversations.cut(resume);
    this.held = resume === undefined ? [] : conversations.held(resume);
    if (resume !== undefined) {
      this.translator.contextTokens = lastContext(conversations.path(resume));
    }
    this.recorder = new Recorder((entry) => this.write({ entry }));
    mkdir(host.directory, { recursive: true });
    this.folders = startFolders(host.directory, opts.runDirectory);
    this.repos = opts.access === 'main' ? opts.dirs.map((dir) => landing(dir) ?? dir) : [];
    this.runDirectory = landing(opts.cwd) ?? opts.cwd;
    this.folder = startFolder(this.folders, opts.agent, this.session);
    this.socket = hookSocket();
    this.sandbox = opts.agent !== undefined && opts.access !== 'main';
    this.waits = { ...WAITS, ...host.waits };
    this.known = resume !== undefined;
    this.worker = this.startProcess();
    this.pinging = setInterval(() => this.ping(), this.waits.pingMs);
    this.pinging.unref();
  }

  private startProcess(): Worker {
    const { host, opts } = this;
    // Before the process: a folder that cannot be made must leave none behind.
    this.writeFolder();
    const env = workerEnv(host, opts.env);
    // Grok reads the hooks of the git root: a repository around the start folders would hide theirs.
    env.GIT_CEILING_DIRECTORIES = [this.folders, env.GIT_CEILING_DIRECTORIES]
      .filter(Boolean)
      .join(delimiter);
    const worker = startWorker(
      host,
      { ...env, [PROCESS_MARK]: this.mark },
      { message: (message) => this.receive(message), exit: (reason) => this.exited(reason) },
    );
    if (worker.pid !== undefined) {
      host.hooks.processStarted?.(this.session, opts.agent?.id, worker.pid, this.mark);
    }
    worker.send({
      type: 'open',
      agentId: this.agentId,
      resume: this.known,
      held: this.held.map(outgoing),
      config: {
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
        autoReview: opts.permissionMode === 'auto',
        readOnly: opts.access === 'read-only',
        cwd: this.folder,
        dirs: [...new Set([opts.cwd, ...opts.dirs])],
        hookSocket: this.socket,
        sandbox: this.sandbox,
        mcp: opts.mcp,
        store: join(host.directory, 'store', this.agentId),
      },
    });
    return worker;
  }

  private sendPending(seq: number, pending: Pending): void {
    this.pending.set(seq, pending);
    if (!this.replacing) this.worker.send(pending.message);
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }

  // An agent's message joins the turn at work; a main's waits, the server steering what it chooses.
  send(input: RunnerInput): Promise<void> {
    if (this.output.isClosed) {
      return Promise.reject(new RucherError('HARNESS_UNAVAILABLE', 'Grok Build has stopped'));
    }
    if (this.opts.agent) {
      this.waiting.push(input);
      this.flush();
    } else this.queue(input);
    return Promise.resolve();
  }

  // Nothing passes a steered message that may still come back.
  private flush(): void {
    if (this.steered.length === 0) {
      const at = (input: RunnerInput) => this.steeredAt.get(input)!;
      for (const input of this.returned.splice(0).sort((a, b) => at(a) - at(b))) this.queue(input);
    } else if (this.returned.length > 0) return;
    while (!this.closing && !this.output.isClosed) {
      const [next] = this.waiting;
      if (!next) return;
      const joins = this.joins(next);
      if (!joins && this.steered.length > 0) return;
      this.waiting.shift();
      if (!joins) this.queue(next);
      // Not awaited: Grok answers once the model has the message, after its running command.
      else {
        // In the answer's own step: the end of the turn may be read before any callback runs.
        void this.steer(next, () => {
          this.returned.push(next);
          this.flush();
        });
      }
    }
  }

  // Never past a message that waits for its own turn.
  private joins(input: RunnerInput): boolean {
    const [running, ...behind] = this.pending;
    return (
      !this.replacing &&
      !input.images?.length &&
      running?.[1].started === true &&
      running[0] !== this.interrupted &&
      !behind.some(([, pending]) => pending.input)
    );
  }

  private queue(input: RunnerInput): void {
    if (this.closing || this.over || this.output.isClosed) return;
    this.output.push({ type: 'activity', activity: 'working' });
    // Over whatever a command may have done to it since.
    this.writeFolder();
    const seq = ++this.seq;
    const held = new Set(this.held.map(({ text }) => text));
    const lost = this.cut ? this.conversations.unfinished(this.agentId, held) : undefined;
    const message: Pending['message'] = {
      type: 'send',
      seq,
      ...outgoing(input),
      ...(this.effort ? { effort: this.effort } : {}),
      cut: this.cut,
      ...(lost === undefined ? {} : { lost }),
    };
    this.sendPending(seq, {
      message,
      input,
      cut: this.cut,
      ...(lost === undefined ? {} : { lost }),
    });
    this.cut = false;
  }

  steer(input: RunnerInput, handedBack?: () => void): Promise<'delivered' | 'requeue'> {
    // Grok steers text only, and only a turn under way.
    const running = [...this.pending.values()].some((pending) => pending.input);
    if (input.images?.length || !running || this.replacing || this.output.isClosed) {
      return Promise.resolve('requeue');
    }
    const seq = ++this.seq;
    this.steered.push(input);
    this.unanswered.add(input);
    this.steeredAt.set(input, seq);
    this.appended.delete(input);
    return new Promise((resolve) => {
      this.steering.set(seq, (outcome) => {
        this.unanswered.delete(input);
        if (outcome === 'requeue') {
          this.steered = this.steered.filter((one) => one !== input);
          handedBack?.();
        }
        resolve(outcome);
      });
      this.worker.send({ type: 'steer', seq, text: steeredText(input.text) });
    });
  }

  compact(): Promise<void> {
    if (this.output.isClosed) return Promise.resolve();
    const seq = ++this.seq;
    // Behind a turn, it shows once it runs.
    const shown = this.pending.size === 0;
    this.output.push({ type: 'activity', activity: 'working' });
    if (shown) this.output.push({ type: 'compacting', active: true });
    this.sendPending(seq, {
      message: { type: 'compact', seq },
      compaction: { shown, done: false },
    });
    return Promise.resolve();
  }

  interrupt(): Promise<void> {
    const [running] = this.pending.keys();
    if (running !== undefined) {
      this.interrupted = running;
      if (!this.replacing) this.stop(running);
    }
    return Promise.resolve();
  }

  private stop(seq: number): void {
    this.worker.send({ type: 'cancel', seq });
    // Asked again, it does not wait longer.
    this.interrupting ??= this.unlessHeld(this.waits.interruptMs, (timer) => {
      this.interrupting = timer;
      if (!timer) void this.replace(seq);
    });
  }

  // A worker the machine's brake holds answers nothing and is not stuck: it gets the time again.
  // `then` is given the next timer, none when the time is up.
  private unlessHeld(ms: number, then: (timer?: NodeJS.Timeout) => void): NodeJS.Timeout {
    return setTimeout(
      () => then(this.isHeld() ? this.unlessHeld(ms, then) : undefined),
      ms,
    ).unref();
  }

  private isHeld(): boolean {
    return this.worker.pid !== undefined && processHeld(this.worker.pid);
  }

  private settle(): void {
    const [running] = this.pending.keys();
    if (running === undefined) return;
    this.settling ??= this.unlessHeld(this.waits.settleMs, (timer) => {
      if (timer) this.settling = timer;
      else void this.replace(running);
    });
  }

  private unsettle(): void {
    clearTimeout(this.settling);
    this.settling = undefined;
  }

  // A long command or thought leaves the worker free to answer: one that does not is blocked, and
  // ends as a process that died.
  private ping(): void {
    if (this.replacing || this.closing) return;
    if (this.pending.size === 0 || (this.missed > 0 && this.isHeld())) this.missed = 0;
    if (this.pending.size === 0) return;
    if (this.missed >= MISSED_PINGS) return void this.worker.close();
    this.missed++;
    this.worker.send({ type: 'ping' });
  }

  private clearWaits(): void {
    clearTimeout(this.interrupting);
    this.interrupting = undefined;
    this.unsettle();
  }

  // The turn ends now, and the conversation goes on in another process.
  private async replace(seq: number): Promise<void> {
    const pending = this.pending.get(seq);
    if (this.replacing || this.closing || this.output.isClosed || !pending) return;
    this.replacing = true;
    const stuck = this.worker;
    const over = this.settling !== undefined;
    const { message, started } = pending;
    this.requeueSteers();
    // Only the turn taken up before it is over: the message still has its own to open.
    if (over && message.type === 'send' && !started && this.interrupted !== seq) {
      pending.message = { ...message, cut: false };
      this.clearWaits();
    } else {
      const ended = over && (started || message.type === 'compact');
      this.finished(seq, ended ? 'finished' : 'cancelled', undefined);
    }
    try {
      await stuck.close();
      // What a cut turn was running must not go on.
      if (!over) await endMarked(this.mark);
      if (this.closing) return;
      await this.removeSocket();
      if (this.closing) return;
      this.socket = hookSocket();
      this.worker = this.startProcess();
    } catch (error) {
      this.replacing = false;
      return this.exited((error as Error).message);
    }
    this.replacing = false;
    this.missed = 0;
    for (const { message } of this.pending.values()) this.worker.send(message);
    if (this.interrupted !== undefined) this.stop(this.interrupted);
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

  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    _answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean {
    const asked = this.asked.get(id);
    if (!asked) return false;
    this.asked.delete(id);
    if (allow && scope === 'session' && asked.key !== undefined) this.allowed.add(asked.key);
    this.output.push({ type: 'activity', activity: 'working' });
    this.worker.send({ type: 'approval', id: asked.id, allow, ...(reason ? { reason } : {}) });
    return true;
  }

  // A turn under way is left cut, to be taken up again, so its command must not go on.
  async close({ keepProcesses = false } = {}): Promise<void> {
    const working = !keepProcesses && [...this.pending.values()].some((pending) => pending.input);
    this.closing = true;
    clearInterval(this.pinging);
    this.clearWaits();
    this.settleSteers();
    this.cancelAsked();
    await this.worker.close();
    this.holdUnproven();
    if (working) await endMarked(this.mark);
    this.output.close();
    await this.removeSocket();
  }

  private writeFolder(): void {
    writeStartFolder(this.folder, this.opts, {
      hook: {
        script:
          this.host.hookScript ??
          fileURLToPath(new URL(`./hook${extname(import.meta.url)}`, import.meta.url)),
        socket: this.socket,
        answerMs: this.host.hookAnswerMs ?? HOOK_ANSWER_MS,
      },
      sandbox: this.sandbox,
      network: this.host.sandboxNetwork ?? 'allow',
    });
  }

  private async removeSocket(): Promise<void> {
    if (process.platform !== 'win32') await removeFolderIn(tmpdir(), dirname(this.socket));
  }

  private async judge(call: HookCall): Promise<HookVerdict> {
    if (call.event === 'subagentStart') return { deny: subagentRefusal() };
    if (call.event === 'postToolUse') {
      const context = this.host.hooks.postToolUse?.(this.session, this.opts.agent?.id);
      return context ? { context } : {};
    }
    if (call.event !== 'preToolUse' || !call.tool) return { deny: 'Rucher cannot read this call.' };
    let tool = call.tool;
    if (tool.startsWith('MCP:')) {
      if (call.server !== 'rucher') return { deny: 'Only Rucher’s own MCP server is allowed.' };
      tool = `mcp__rucher__${tool.slice(4)}`;
    }
    let input = call.input;
    let cwd = call.cwd || this.opts.cwd;
    let rewritten: HookVerdict = {};
    // Grok's shell keeps its folder between commands without saying which: each is given one, so
    // that the folder judged is the one it runs in.
    if (tool === 'Shell') {
      const given = (input ?? {}) as { cwd?: unknown };
      const asked = typeof given.cwd === 'string' && given.cwd ? given.cwd : (call.cwd ?? '');
      cwd = absolute(asked || this.opts.cwd, this.opts.cwd);
      input = { ...given, cwd };
      if (given.cwd !== cwd) rewritten = { input };
    }
    const refused = refusal(tool, input, cwd, this.folders, this.host.env);
    if (refused) return { deny: refused };
    const { agent, roots, access } = this.opts;
    const verdict = await this.host.hooks.preToolUse({
      session: this.session,
      ...(agent ? { agent: agent.id } : {}),
      tool,
      input,
      cwd,
      roots,
      access,
      // A sandbox does not replace the redirect check: the guard stays whole.
      fenced: false,
    });
    if (verdict) return { deny: verdict.reason };
    // The guard also lets a read-only agent write its temporary folders and its sandbox.
    if (agent && access === 'read-only') {
      const { action, filePath } = grokBuildDialect.toolCall(tool, input, cwd);
      if (action === 'write-file' && !this.own(filePath ?? '')) return { deny: OWN_FILES_ONLY };
    }
    return rewritten;
  }

  private checked(call: HookCall): Promise<HookVerdict> {
    return this.judge(call).catch(() => ({
      deny: 'Rucher could not check this call, so it is refused.',
    }));
  }

  private answer(id: number, call: HookCall): void {
    const { worker } = this;
    void this.checked(call).then((verdict) => worker.send({ type: 'verdict', id, ...verdict }));
  }

  private refuse(id: number, reason: string): void {
    this.worker.send({ type: 'approval', id, allow: false, reason });
  }

  private ask(id: number, request: Approval): void {
    if (request.kind === 'mcp' || request.kind === 'read') return this.asks(id, request);
    const shell = request.kind === 'shell';
    // The hook comes before the request: without it the guard is not running.
    if (!shell && !this.hooked.has(request.toolCallId ?? '')) return this.unguarded();
    this.judging.add(id);
    const { worker } = this;
    const call: HookCall = shell
      ? { tool: 'Shell', input: { command: request.command, cwd: request.workingDirectory } }
      : { tool: request.kind === 'write' ? 'Write' : 'Delete', input: { file_path: request.path } };
    void this.checked({ ...call, event: 'preToolUse' }).then(({ deny }) => {
      // Another worker numbers its own from the start.
      if (this.worker !== worker || !this.judging.delete(id)) return;
      if (deny !== undefined) return this.refuse(id, deny);
      if (!shell && this.own(request.path)) {
        this.worker.send({ type: 'approval', id, allow: true });
        return;
      }
      if (this.opts.permissionMode === 'auto') {
        const reason = 'reason' in request ? request.reason : undefined;
        return this.refuse(id, reason ?? 'Refused by auto-review');
      }
      this.asks(id, request);
    });
  }

  // Grok takes the folders it is given beside its own for outside its workspace.
  private own(path: string): boolean {
    const { agent, access, roots, permissionMode } = this.opts;
    // In default mode a session's person is asked.
    if (access === 'main') return permissionMode === 'auto' && this.inRepository(path);
    if (agent === undefined) return false;
    // Of a read-only agent's roots, the report and notes, not the sandbox.
    const mine = access === 'read-only' ? roots.filter((root) => extname(root) === '.md') : roots;
    return owns(mine, path);
  }

  // A repository around the run directory does not give it away.
  private inRepository(path: string): boolean {
    if (!owns(this.repos, path)) return false;
    if (!inside(landing(path)!, this.runDirectory)) return true;
    const nested = this.repos.filter((repo) => strictlyInside(repo, this.runDirectory));
    return owns(nested, path);
  }

  private saw(call: HookCall): void {
    if (call.event !== 'preToolUse') return;
    if (call.tool !== 'Shell') {
      if (call.id) this.hooked.add(call.id);
      return;
    }
    const command = commandOf(call.input);
    this.shown.set(command, (this.shown.get(command) ?? 0) + 1);
  }

  // Whether this update tells of a call that ran with no hook.
  private unseen({ type, callId, toolCall }: Update): boolean {
    const kind = toolCall?.type ?? '';
    const status = (toolCall?.result as { status?: string } | undefined)?.status;
    if (type !== 'tool-call-completed' || !HOOKED.has(kind)) return false;
    const seen =
      kind === 'shell' ? this.release(callId ?? '', commandOf(toolCall?.args)) : undefined;
    // One that failed may never have run.
    return status === 'success' && !(seen ?? this.hooked.has(callId ?? ''));
  }

  // Whether the hook showed this command. An end told again is not another call.
  private release(callId: string, command: string): boolean {
    if (this.ended.has(callId)) return true;
    this.ended.add(callId);
    const count = this.shown.get(command);
    if (!count) return false;
    if (count === 1) this.shown.delete(command);
    else this.shown.set(command, count - 1);
    return true;
  }

  // The fence is gone: nothing more may run.
  private unguarded(): void {
    const [running] = this.pending.keys();
    if (running !== undefined) this.worker.send({ type: 'cancel', seq: running });
    this.cancelAsked();
    this.emit(this.translator.end());
    this.write({ turn: 'closed' });
    this.abandon({ kind: 'other', message: UNGUARDED });
  }

  private asks(id: number, request: Approval): void {
    const key =
      request.kind === 'shell'
        ? JSON.stringify([request.command, request.workingDirectory])
        : undefined;
    if (key !== undefined && this.allowed.has(key)) {
      this.worker.send({ type: 'approval', id, allow: true });
      return;
    }
    const described =
      request.kind === 'mcp'
        ? describeTool('mcp', {
            providerIdentifier: request.serverName,
            toolName: request.toolName,
            args: request.args,
          })
        : describeTool(
            request.kind,
            request.kind === 'shell' ? { command: request.command } : { path: request.path },
          );
    const { name, ...line } = described;
    const event = randomUUID();
    this.asked.set(event, { id, ...(key === undefined ? {} : { key }) });
    const reason = 'reason' in request ? request.reason : undefined;
    this.output.push({ type: 'activity', activity: 'waiting' });
    this.output.push({
      type: 'permission',
      id: event,
      tool: name,
      ...line,
      raw: request,
      toolCallId: toolId(request.toolCallId),
      cause: 'mode',
      ...(request.kind === 'shell' ? { sessionGrants: [`Shell(${request.command})`] } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  private cancelAsked(only?: number): void {
    if (only === undefined) this.judging.clear();
    else this.judging.delete(only);
    for (const [event, asked] of this.asked) {
      if (only !== undefined && asked.id !== only) continue;
      this.asked.delete(event);
      this.output.push({ type: 'permission-cancelled', id: event });
    }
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
      this.follows(event);
      this.recorder.record(event, () => this.translator.messageId);
      this.output.push(event);
    }
  }

  private follows(event: RunnerEvent): void {
    let id: string | undefined;
    if (event.type === 'tool') id = event.status === 'started' ? event.id : undefined;
    else if ('messageId' in event) id = event.messageId;
    if (id === undefined) return;
    for (const input of this.steered) {
      const appended = this.appended.get(input);
      if (appended) appended.before ??= id;
    }
  }

  // Grok has put a steered message here; it shows here once read.
  private place(input: RunnerInput): void {
    this.emit(this.translator.split());
    const id = input.id ?? randomUUID();
    this.write({ place: id });
    this.appended.set(input, { proof: proof(), id });
  }

  // A line of Rucher's own in the conversation.
  private note(text: string): void {
    const messageId = randomUUID();
    const at = new Date().toISOString();
    this.write({
      entry: { id: messageId, role: 'user', kind: 'event', text, context: [], at },
    });
    this.output.push({ type: 'message', messageId, role: 'assistant', text, synthetic: true });
  }

  // The model reads this message now. unsent: Grok does not have it.
  private read(input: RunnerInput, unsent = false): void {
    const appended = this.appended.get(input);
    this.appended.delete(input);
    if (!appended) this.emit(this.translator.written());
    const id = appended?.id ?? input.id ?? randomUUID();
    this.write({
      entry: userEntry(input, id, new Date().toISOString()),
      ...(unsent ? imageNumbers(input) : sentAs(input)),
    });
    if (!input.id) return;
    const before = appended?.before;
    this.output.push({ type: 'delivered', id: input.id, ...(before ? { before } : {}) });
  }

  private receive(message: FromWorker): void {
    // What a closing worker still says must not end the turn it leaves cut.
    if (this.closing || this.replacing) return;
    this.missed = 0;
    switch (message.type) {
      case 'opened':
        this.agentId = message.agentId;
        this.known = true;
        this.window = message.window;
        this.resolveRef?.(message.agentId);
        this.output.push({
          type: 'run',
          model: message.model,
          ...(message.effort ? { effort: message.effort } : {}),
          permissionMode: this.opts.permissionMode,
        });
        return;
      case 'hook':
        this.saw(message.call);
        this.answer(message.id, message.call);
        return;
      case 'approve':
        this.ask(message.id, message.request);
        return;
      case 'approval-cancelled':
        this.cancelAsked(message.id);
        return;
      case 'unsandboxed':
        // Said once a conversation.
        if (this.conversations.entries(this.agentId).some((one) => one.text === NO_SANDBOX)) return;
        this.note(NO_SANDBOX);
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
        this.unsettle();
        pending.unproven = proof();
        pending.carried = this.held;
        this.write({ turn: 'open' });
        this.readHeld();
        this.read(pending.input);
        return;
      }
      case 'update': {
        const { update } = message;
        if (update.type === 'turn-ended') this.settle();
        else if (update.type === 'step-started' || update.type === 'tool-call-started') {
          this.unsettle();
        }
        if (update.type === 'user-message-appended') {
          const input = this.steered.find(
            (one) => !this.appended.has(one) && steeredText(one.text) === update.userMessage?.text,
          );
          if (input) this.place(input);
        } else if (update.type === 'summary-started') {
          this.output.push({ type: 'compacting', active: true });
        } else if (update.type === 'summary-completed') {
          this.compacted('auto', update.failed === true);
        } else {
          this.prove(update.type);
          this.emit(this.translator.update(update));
          const { contextTokens } = this.translator;
          if (update.type === 'model-call-completed' && contextTokens) {
            this.write({ context: contextTokens });
          }
          if (this.unseen(update)) this.unguarded();
        }
        return;
      }
      case 'summary':
        if (message.status === 'running') this.compacting();
        else {
          this.compacted('manual', message.status === 'error');
          this.settle();
        }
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
    for (const input of this.held) {
      if (input.read) this.write(sentAs(input));
      else this.read(input);
    }
    this.held = [];
    this.write({ held: [] });
  }

  // The model reads a steered message only if its step is saved.
  private prove(type: string): void {
    const [running] = this.pending.values();
    if (running?.unproven?.(type)) delete running.unproven;
    const kept = this.steered.filter((one) => this.appended.get(one)?.proof(type));
    if (kept.length === 0) return;
    this.steered = this.steered.filter((one) => !kept.includes(one));
    for (const input of kept) this.read(input);
    this.flush();
  }

  // What a cut turn may not have saved goes again with the next message. It already shows as read.
  // After a refusal, what has had its second try is dropped.
  private hold({ input, carried, lost, takenUp, unproven }: Pending, failure?: Failure): void {
    if (!input || !unproven) return;
    const again = !failure || passes(failure);
    const parts: RunnerInput[] = [
      ...(again && lost !== undefined && !takenUp ? [{ text: lost }] : []),
      ...(again ? (carried ?? []) : []),
      input,
    ];
    this.held.push(...parts.map((part) => ({ ...part, read: true as const })));
    this.write({ held: this.held });
  }

  private holdUnproven(): void {
    for (const pending of this.pending.values()) this.hold(pending);
  }

  // The conversation cannot go on: the runner ends.
  private abandon(failure: Failure): void {
    if (this.pending.size > 0) this.fail(failure);
    else this.output.push({ type: 'error', message: failureReason(failure, this.host.env) });
    this.holdUnproven();
    this.pending.clear();
    this.settleSteers();
    this.closing = true;
    clearInterval(this.pinging);
    this.clearWaits();
    this.output.close();
    void this.worker.close().then(() => this.removeSocket());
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
    this.write({ context: null });
    this.output.push({ type: 'compacted', id, ...compaction });
  }

  private finished(seq: number, status: string, failure: Failure | undefined): void {
    const pending = this.pending.get(seq);
    if (!pending) return;
    this.pending.delete(seq);
    this.clearWaits();
    this.cancelAsked();
    // A call with no end by now gets none.
    this.shown.clear();
    const interrupted = status === 'cancelled' || this.interrupted === seq;
    if (this.interrupted === seq) this.interrupted = undefined;
    const { input, compaction, started, takenUp } = pending;
    if (status !== 'finished') this.hold(pending, failure);
    if (input && !started) {
      if (status === 'cancelled') {
        this.held.push(input);
        this.write({ held: this.held });
      }
      if (pending.cut && !takenUp) this.cut = true;
    }
    // A send that failed: unread, the server would wait for it, and what is held, for ever.
    if (input && !started && status === 'error') {
      this.held = this.held.map((one) => {
        if (!one.read) this.read(one, true);
        return { ...one, read: true };
      });
      this.read(input, true);
      if (failure && passes(failure)) {
        this.held.push({ ...input, read: true });
      } else {
        this.held = [];
        this.note(NOT_SENT);
      }
      this.write({ held: this.held });
    }
    // A compaction that ended with no word of it.
    if (compaction && !compaction.done && (compaction.shown || failure)) {
      this.output.push({
        type: 'compacting',
        active: false,
        ...(failure ? { error: failureReason(failure, this.host.env) } : {}),
      });
    }
    // A turn that ends well saves all it took; one cut short leaves it unread.
    const taken = this.steered.filter((one) => !this.unanswered.has(one));
    this.steered = this.steered.filter((one) => this.unanswered.has(one));
    if (status === 'finished') for (const input of taken) this.read(input);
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
    if (status !== 'finished') this.returned.push(...taken);
    this.flush();
  }

  private fail(failure: Failure): void {
    if (failure.kind === 'rate-limit') {
      this.output.push({
        type: 'out-of-tokens',
        ...(failure.until ? { until: failure.until } : {}),
      });
    }
    this.output.push({ type: 'error', message: failureReason(failure, this.host.env) });
    this.output.push({
      type: 'turn-end',
      reason: 'failed',
      ...(passes(failure) ? {} : { refused: true as const }),
    });
  }

  private settleSteers(): void {
    this.over = true;
    this.requeueSteers();
  }

  private requeueSteers(): void {
    for (const settle of this.steering.values()) settle('requeue');
    this.steering.clear();
  }

  private exited(reason: string): void {
    if (this.replacing) return;
    clearInterval(this.pinging);
    this.clearWaits();
    this.settleSteers();
    if (this.closing) return;
    this.cancelAsked();
    void this.removeSocket();
    if (this.pending.size > 0) {
      // The turn stays open in the record: it was cut.
      this.holdUnproven();
      this.emit(this.translator.end());
      this.fail({ kind: 'other', message: `Grok Build stopped (${reason})`, passing: true });
      this.pending.clear();
    }
    this.output.close();
  }
}
