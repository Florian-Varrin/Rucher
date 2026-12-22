import {
  archiveSession,
  gitCleanup,
  type AgentRuntime,
  type Carnet,
  type CarnetStore,
  type EnqueueMainContextInput,
  contextSettings,
  interfaceById,
  launchRequestLabel,
  journalPermission,
  listWorkspaces,
  type MainContextDelivery,
  type MainContextVia,
  prepareServerNew,
  prepareServerResume,
  prepareServerTakeOver,
  type ServerStart,
  type Session,
  type SessionKind,
  type SessionState,
  sessionExtras,
  sessionFiles,
  takeMainContext,
} from '@rucher/core';
import {
  type Effort,
  ERROR_CODES,
  HARNESS_IDS,
  isEffort,
  type ChatCommandsParams,
  type ChatTarget,
  type ContextGaugeView,
  type Harness,
  type HarnessCommand,
  type HarnessId,
  type HarnessInfo,
  type InterfaceId,
  type LaunchRequest,
  ProtocolError,
  RucherError,
  type PermissionScope,
  type QueuedMessage,
  type Runner,
  type RunnerInfo,
  type RunnerInput,
  type SessionSummary,
  slashName,
} from '@rucher/protocol';
import { AgentRunners, type MainState } from './agent-runners.ts';
import { harnessInfo } from './harness-info.ts';
import {
  type CompactionState,
  type Emit,
  forwardCompaction,
  forwardStream,
  gaugeView,
  harnessPermissionMode,
  Permissions,
  setCompacting,
} from './runner-events.ts';
import { Outbox, shownText } from './outbox.ts';
import type { HistoryReader } from './history.ts';
import type { Tokens } from './tokens.ts';

export type { Emit } from './runner-events.ts';

interface Live extends CompactionState {
  // The mode asked of the harness; the one it runs comes with its first run event.
  permissionMode: string;
  session: string;
  runner: Runner;
  token: string;
  activity: RunnerInfo['activity'];
  // Set from the close request until the runner has stopped: its late events are dropped.
  closing?: Promise<Session>;
  // A new session whose runner has sent nothing yet: if it fails now, nothing is kept.
  unstarted: boolean;
  // Its conversation exists on the harness: an agent can fork it.
  conversed: boolean;
  // Its turn ended, but it goes on with a message it holds: the end is told once none is left.
  goesOn: boolean;
  context?: ContextGaugeView;
}

export interface RunnersOptions {
  store: CarnetStore;
  env: NodeJS.ProcessEnv;
  harness: Harness;
  tokens: Tokens;
  mcpUrl: () => string;
  emit: Emit;
  // After a Carnet write, so subscribers see it without waiting for the next poll.
  changed: () => void;
  log: (line: string) => void;
  history: HistoryReader;
  closeTimeoutMs?: number | undefined;
}

export function sessionSummary(
  session: Session,
  state: SessionState,
  extras: Pick<SessionSummary, 'title' | 'runTag' | 'waitingCount' | 'can' | 'holder'>,
): SessionSummary {
  return {
    ...extras,
    id: session.id,
    name: session.name,
    workspace: session.workspace,
    kind: session.kind,
    activity: state.activity,
    age: state.age,
    archivedAt: session.archivedAt,
    interface: session.interface as InterfaceId,
    mode: session.mode,
    harness:
      session.harness && (HARNESS_IDS as readonly string[]).includes(session.harness)
        ? (session.harness as HarnessId)
        : null,
    model: session.model,
    effort: isEffort(session.effort) ? session.effort : null,
    attachedTo: session.attachedTo,
    lastActiveAt: session.lastActiveAt,
  };
}

function closingError(session: Session): ProtocolError {
  return new ProtocolError(
    ERROR_CODES.INVALID_PARAMS,
    `Session ${session.name ?? session.id} is closing: session.resume once it is closed`,
  );
}

function refuseClosing(live: Live, session: Session): void {
  if (live.closing) throw closingError(session);
}

// The sessions this server drives: one runner per session for its main, and one per working agent.
export class Runners {
  private readonly live = new Map<string, Live>();
  // Until the main has stopped too: an agent started meanwhile would outlive its session.
  private readonly closings = new Map<string, Promise<SessionSummary>>();
  private readonly permissions: Permissions;
  private readonly agents: AgentRunners;
  private readonly outbox: Outbox;
  // The last list each conversation's harness gave, for one whose runner has stopped.
  private readonly known = new Map<string, HarnessCommand[]>();

  constructor(private readonly options: RunnersOptions) {
    this.permissions = new Permissions(
      options.emit,
      {
        journal: (call, verdict) => {
          journalPermission(options.store.forSession(call.session), call, verdict);
        },
      },
      options.log,
      (id) => {
        const { session } = this.resolve(id);
        return session.name ?? session.id.slice(0, 8);
      },
    );
    this.outbox = new Outbox(options.emit);
    this.agents = new AgentRunners({
      ...options,
      outbox: this.outbox,
      permissions: this.permissions,
      main: (session) => this.mainState(session),
      closing: (session) => this.closings.has(session),
      openMain: (session) => {
        if (session.mode !== 'server' || this.live.has(session.id)) return;
        try {
          this.resume(session.id);
        } catch (error) {
          this.options.log(`session ${session.id} did not reopen: ${(error as Error).message}`);
        }
      },
    });
  }

  get size(): number {
    return this.live.size + this.agents.size;
  }

  get busy(): number {
    return (
      [...this.live.values()].filter((live) => live.activity === 'working').length +
      this.agents.busy
    );
  }

  private mainState(session: Session): MainState {
    const live = this.live.get(session.id);
    return {
      working: live !== undefined && live.activity !== 'idle',
      conversed:
        live?.conversed ??
        sessionFiles(session)?.hasConversation(session, this.options.env) ??
        false,
    };
  }

  // What core gestures ask of the agents; its close is an agent's, Runners' own a session's.
  readonly runtime: AgentRuntime = {
    launch: (agent) => this.agents.launch(agent),
    wake: (agent, message) => this.agents.wake(agent, message),
    restart: (agent, message) => this.agents.restart(agent, message),
    close: (agent) => this.agents.close(agent),
    enqueueMain: (session: string, input: EnqueueMainContextInput) => {
      this.options.store.forSession(session).mainContext.enqueue(session, input);
    },
    forkUnavailable: (session) => this.forkUnavailable(this.resolve(session).session),
    efforts: (model) => this.options.harness.capabilities.effort(model),
    resources: (agent) => this.agents.resources(agent),
    refreshResources: (agent) => this.agents.refresh(agent),
  };

  inThread(agent: number): boolean {
    return this.agents.isAnsweringThread(agent);
  }

  /** The main's last gauge; undefined until its runner ends a turn. */
  context(session: string): ContextGaugeView | undefined {
    return this.live.get(session)?.context;
  }

  /**
   * The main's queued context, marked delivered, for a route that reaches it anyway: never a
   * message of its own, which would make it answer.
   */
  mainContext(session: string, via: MainContextVia): string | undefined {
    const delivery = this.takeContext(session, via);
    if (delivery) this.tellContext(session, delivery);
    return delivery?.text;
  }

  private tellContext(session: string, { lines, via, at }: MainContextDelivery): void {
    this.options.emit('main.context', { session, lines, via, at });
  }

  private takeContext(session: string, via: MainContextVia): MainContextDelivery | undefined {
    try {
      return takeMainContext(this.options.store.forSession(session), session, via);
    } catch (error) {
      this.options.log(`session ${session} context not delivered: ${(error as Error).message}`);
      return undefined;
    }
  }

  // Why this session's main cannot be forked now; null when it can.
  forkUnavailable(session: Session): string | null {
    const { harness } = this.options;
    if (!harness.capabilities.fork || !harness.fork) {
      return `the ${harness.id} harness cannot fork`;
    }
    if (!this.mainState(session).conversed) return 'the session has no conversation yet';
    return null;
  }

  compactAvailable(): boolean {
    return this.options.harness.capabilities.compact;
  }

  harnesses(): HarnessInfo[] {
    return [harnessInfo(this.options.harness)];
  }

  ids(): string[] {
    return [...this.live.keys()];
  }

  sessions(): { id: string; name: string | null }[] {
    return this.ids().map((id) => ({ id, name: this.resolve(id).session.name }));
  }

  info(): RunnerInfo[] {
    return [
      ...[...this.live.values()].map((live) => ({
        session: live.session,
        agent: null,
        harness: this.options.harness.id,
        activity: live.activity,
        permissions: this.permissions.of(live.session, undefined),
        ...(live.context ? { context: live.context } : {}),
        compact: this.compactAvailable() && typeof live.runner.compact === 'function',
        images: this.options.harness.capabilities.images,
        ...(live.compacting ? { compacting: true } : {}),
      })),
      ...this.agents.info(),
    ];
  }

  resolve(reference: string): { carnet: Carnet; session: Session } {
    const { store, env } = this.options;
    try {
      const carnet = store.forSession(reference);
      return { carnet, session: carnet.sessions.require(reference) };
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
    }
    for (const workspace of listWorkspaces(env)) {
      const carnet = store.workspace(workspace);
      try {
        return { carnet, session: carnet.sessions.find(reference) };
      } catch (error) {
        if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
      }
    }
    throw new RucherError('SESSION_NOT_FOUND', `Unknown session ${reference}`, 'rucher sessions');
  }

  create(params: {
    workspace: string;
    name?: string | undefined;
    kind: SessionKind;
    model?: string | undefined;
    effort?: Effort | undefined;
  }): SessionSummary {
    const carnet = this.options.store.workspace(params.workspace);
    const start = prepareServerNew(carnet, {
      kind: params.kind,
      name: params.name,
      harness: this.options.harness.id,
      model: params.model,
      effort: params.effort,
      env: this.options.env,
    });
    return this.start(carnet, start, true);
  }

  // takeOver moves a detached terminal session to the server first.
  resume(reference: string, options: { takeOver?: boolean | undefined } = {}): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const live = this.live.get(session.id);
    if (live) {
      refuseClosing(live, session);
      return this.summarize(carnet, session);
    }
    if (!options.takeOver || interfaceById(session.interface).mode === 'server') {
      return this.start(carnet, prepareServerResume(carnet, session, this.options.env), false);
    }
    try {
      const start = prepareServerTakeOver(carnet, session, {
        harness: this.options.harness.id,
        env: this.options.env,
      });
      return this.start(carnet, start, false);
    } catch (error) {
      // The move is for good only once the server runs it: the terminal keeps it otherwise.
      try {
        carnet.sessions.setInterface(session.id, session.interface as InterfaceId, session.harness);
      } catch (restore) {
        this.options.log(
          `session ${session.id} interface not restored: ${(restore as Error).message}`,
        );
      }
      this.options.changed();
      throw error;
    }
  }

  // created: the row was made for this start, so a failure leaves nothing behind.
  private start(carnet: Carnet, start: ServerStart, created: boolean): SessionSummary {
    const { harness, tokens } = this.options;
    const { session } = start;
    // Refused while an interactive process or another server holds it.
    const attached = carnet.sessions.attach(session.id, { kind: 'server' });
    const token = tokens.mint({ session: session.id, agent: null });
    const { compactAt } = contextSettings(carnet);
    const opts = {
      cwd: start.cwd,
      dirs: start.dirs,
      ...(session.model ? { model: session.model } : {}),
      ...(isEffort(session.effort) ? { effort: session.effort } : {}),
      sessionId: session.id,
      systemAppend: start.systemAppend,
      env: {
        RUCHER_SESSION_ID: session.id,
        ...(session.name ? { RUCHER_SESSION_NAME: session.name } : {}),
      },
      mcp: { url: this.options.mcpUrl(), token },
      access: 'main' as const,
      roots: start.roots,
      permissionMode: harnessPermissionMode(carnet, harness, this.options.log),
      ...(compactAt && harness.capabilities.setCompactAt ? { compactAt } : {}),
    };
    let runner: Runner;
    try {
      runner = start.resume
        ? harness.resume(session.harnessRef ?? session.id, opts)
        : harness.start(opts);
    } catch (error) {
      tokens.revoke(token);
      const label = session.name ?? session.id.slice(0, 8);
      try {
        if (created) carnet.sessions.discard(session.id);
        else carnet.sessions.detachServer(session.id);
      } catch (cleanup) {
        this.options.log(`session ${session.id} cleanup failed: ${(cleanup as Error).message}`);
      }
      this.options.changed();
      throw new RucherError(
        'HARNESS_UNAVAILABLE',
        `Session ${label} did not start: ${(error as Error).message}`,
        created
          ? 'nothing was kept: fix the cause, then create it again'
          : `fix the cause, then resume it: rucher server chat ${label}`,
      );
    }
    const live: Live = {
      permissionMode: opts.permissionMode,
      session: session.id,
      runner,
      token,
      activity: 'idle',
      unstarted: created,
      conversed: start.resume,
      goesOn: false,
    };
    this.live.set(session.id, live);
    void runner.harnessRef.then((ref) => {
      if (ref !== session.id && this.live.get(session.id) === live) {
        carnet.sessions.setHarnessRef(session.id, ref);
      }
    });
    this.options.changed();
    void this.consume(carnet, live);
    this.options.log(`session ${session.id} ${start.resume ? 'resumed' : 'started'}`);
    if (!created) this.agents.resumeDeferred(session.id);
    return this.summarize(carnet, attached);
  }

  private async consume(carnet: Carnet, live: Live): Promise<void> {
    const { emit } = this.options;
    const session = live.session;
    try {
      for await (const event of live.runner.events()) {
        // The harness names its model before any turn: that alone does not start the session.
        if (event.type !== 'run') live.unstarted = false;
        if (live.closing) continue;
        if (forwardStream(emit, session, undefined, event)) continue;
        switch (event.type) {
          case 'permission':
            this.permissions.request(live.runner, session, undefined, event);
            break;
          case 'permission-cancelled':
            this.permissions.cancel(event.id);
            break;
          case 'activity':
            live.activity = event.activity;
            if (event.activity === 'working') carnet.turn.start(session);
            else carnet.turn.wait(session);
            this.options.changed();
            break;
          case 'error':
            this.options.log(`session ${session} error: ${event.message}`);
            break;
          case 'compacting':
          case 'compacted':
            if (event.type === 'compacted') {
              this.options.log(`session ${session} compacted (${event.trigger})`);
            }
            forwardCompaction(emit, live, session, undefined, event);
            break;
          case 'run':
            if (event.permissionMode && event.permissionMode !== live.permissionMode) {
              this.options.log(
                `session ${session}: asked ${live.permissionMode}, harness runs ${event.permissionMode}`,
              );
            }
            if (carnet.sessions.recordRun(session, { model: event.model, keepModel: true })) {
              this.options.changed();
            }
            break;
          case 'context': {
            const { type: _type, ...gauge } = event;
            live.context = gaugeView(gauge, contextSettings(carnet).compactAbove);
            emit('context', { session, ...live.context });
            break;
          }
          case 'turn-end':
            live.conversed = true;
            setCompacting(emit, live, session, undefined, false);
            this.outbox.turnEnded({ session });
            if (event.reason !== 'failed' && this.outbox.waits({ session })) live.goesOn = true;
            else this.endTurn(carnet, live, event.reason === 'failed');
            break;
          case 'delivered':
            live.goesOn = false;
            this.outbox.read({ session }, event.id);
            break;
        }
      }
    } catch (error) {
      this.options.log(`session ${session} runner failed: ${(error as Error).message}`);
    }
    if (live.closing || this.live.get(session) !== live) return;
    try {
      if (live.unstarted) this.options.log(`session ${session} never started: removed`);
      this.release(carnet, live, live.unstarted);
    } catch (error) {
      this.options.log(`session ${session} release failed: ${(error as Error).message}`);
    }
  }

  private endTurn(carnet: Carnet, live: Live, failed = false): void {
    live.goesOn = false;
    live.activity = 'idle';
    if (failed) carnet.turn.fail(live.session);
    else carnet.turn.end(live.session);
    this.options.changed();
    this.agents.mainIdle(live.session);
  }

  private release(carnet: Carnet, live: Live, discard = false): Session {
    this.live.delete(live.session);
    setCompacting(this.options.emit, live, live.session, undefined, false);
    this.outbox.stopped({ session: live.session });
    this.options.tokens.revoke(live.token);
    this.permissions.forget(live.runner);
    this.agents.mainIdle(live.session);
    const released = carnet.sessions.detachServer(live.session);
    try {
      if (discard) carnet.sessions.discard(live.session);
    } catch (error) {
      this.options.log(`session ${live.session} not removed: ${(error as Error).message}`);
    }
    this.options.changed();
    return released;
  }

  /** A message to the main, an agent of the session, or the main and every agent at work. */
  async send(
    reference: string,
    message: string | RunnerInput,
    target: ChatTarget = { to: 'main' },
  ): Promise<boolean> {
    const input = typeof message === 'string' ? { text: message } : message;
    if (input.images?.length && !this.options.harness.capabilities.images) {
      throw new ProtocolError(
        ERROR_CODES.INVALID_PARAMS,
        `${this.options.harness.id} does not take images`,
      );
    }
    const command = slashName(input.text);
    if (command !== null && this.options.harness.clearCommands?.includes(command)) {
      await this.refuseClear(reference, target, command);
    }
    switch (target.to) {
      case 'main':
        return this.sendMain(reference, input);
      case 'agent': {
        const { carnet, session } = this.resolve(reference);
        const agent = carnet.agents.require(session.id, target.name);
        this.agents.refuseDuringThread(agent);
        await this.agents.send(agent.id, input);
        return true;
      }
      case 'all': {
        const { carnet, session } = this.resolve(reference);
        const working = this.agents.working(session.id);
        // Refused before anything is sent: a broadcast reaches everyone or nobody.
        for (const agent of carnet.agents.list(session.id)) this.agents.refuseDuringThread(agent);
        await this.sendMain(session.id, input);
        // A thread may have opened while the main took it.
        for (const id of working) {
          if (!this.agents.isAnsweringThread(id)) await this.agents.send(id, input);
        }
        return true;
      }
      case 'thread': {
        const { carnet, session } = this.resolve(reference);
        const { discussion, agent } = carnet.discussions.requireThread(session.id, target.id);
        await this.agents.sendThread(carnet, agent, discussion, input);
        return true;
      }
    }
  }

  /** The harness's commands a message to the main or an agent may call; it starts no runner. */
  async commands(
    reference: string,
    target: ChatCommandsParams['target'],
  ): Promise<HarnessCommand[]> {
    const { carnet, session } = this.resolve(reference);
    const agent =
      target.to === 'agent' ? carnet.agents.require(session.id, target.name) : undefined;
    const key = `${session.id}/${agent?.id ?? ''}`;
    const runner = agent ? this.agents.runner(agent.id) : this.live.get(session.id)?.runner;
    const read = await runner?.commands?.();
    if (read) this.known.set(key, read);
    return read ?? this.known.get(key) ?? [];
  }

  // A command of the user's own may bear one of these names, and then runs.
  private async refuseClear(reference: string, target: ChatTarget, command: string): Promise<void> {
    const own = await this.commands(reference, target.to === 'agent' ? target : { to: 'main' });
    if (own.some(({ name }) => name === command)) return;
    throw new ProtocolError(
      ERROR_CODES.INVALID_PARAMS,
      `/${command} is not available in a server session: /compact frees context, a new session starts afresh`,
    );
  }

  /** Stores the human's launch request, then has the main prepare its proposal. */
  async request(reference: string, request: LaunchRequest): Promise<number> {
    const { carnet, session } = this.resolve(reference);
    const { proposal, text } = carnet.launchProposals.request(session.id, request);
    try {
      await this.sendMain(session.id, { text });
    } catch (error) {
      carnet.launchProposals.dismiss(session.id, proposal.id);
      throw error;
    }
    this.options.emit('chat.message', {
      session: session.id,
      messageId: `launch-request-${proposal.id}`,
      role: 'user',
      kind: 'event',
      text: launchRequestLabel(proposal.id, request.instruction),
    });
    return proposal.id;
  }

  private async sendMain(reference: string, input: RunnerInput): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    const conversation = { session: session.id };
    const waits =
      input.id !== undefined &&
      this.options.harness.capabilities.delivery &&
      (live.activity !== 'idle' || this.outbox.unread(conversation));
    live.activity = 'working';
    live.conversed = true;
    carnet.turn.start(session.id);
    this.options.changed();
    // Behind the context block, the harness would read a command as plain text.
    const context =
      slashName(input.text) === null ? this.takeContext(session.id, 'message') : undefined;
    if (context && !waits) this.tellContext(session.id, context);
    if (input.id !== undefined) {
      this.outbox.add(
        {
          ...conversation,
          messageId: input.id,
          text: shownText(input),
          at: new Date().toISOString(),
        },
        waits,
        // The lines travel with the message: they reach the main with it, or not at all.
        context && waits
          ? {
              onRead: () => this.tellContext(session.id, context),
              onDrop: () => carnet.mainContext.restore(session.id, context.ids),
            }
          : {},
      );
    }
    try {
      await live.runner.send({
        ...input,
        text: context ? `${context.text}\n\n${input.text}` : input.text,
      });
    } catch (error) {
      if (input.id !== undefined) this.outbox.remove(conversation, input.id, 'failed');
      throw error;
    }
    return true;
  }

  waiting(messageId: string): boolean {
    return this.outbox.waiting(messageId);
  }

  /** What waits for the model to read it, in the main, an agent or a thread. */
  queued(session: string, agent?: string, thread?: number): QueuedMessage[] {
    return this.outbox.queued({ session, agent }, thread);
  }

  /** Takes back a message still waiting; false when the model has read it, or is about to. */
  async withdraw(
    reference: string,
    agent: string | undefined,
    messageId: string,
  ): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    if (agent !== undefined) {
      return this.agents.withdraw(carnet.agents.require(session.id, agent), messageId);
    }
    const live = this.live.get(session.id);
    const conversation = { session: session.id };
    if (!live?.runner.withdraw || !this.outbox.has(conversation, messageId)) return false;
    if (!(await live.runner.withdraw(messageId))) return false;
    this.outbox.remove(conversation, messageId, 'withdrawn');
    if (live.goesOn && !this.outbox.waits(conversation)) this.endTurn(carnet, live);
    return true;
  }

  async interrupt(reference: string, target: ChatTarget = { to: 'main' }): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    switch (target.to) {
      case 'agent':
        return this.agents.interrupt(carnet.agents.require(session.id, target.name).id);
      case 'all': {
        let interrupted = this.live.has(session.id) && (await this.interruptMain(session));
        for (const id of this.agents.working(session.id)) {
          interrupted = (await this.agents.interrupt(id)) || interrupted;
        }
        return interrupted;
      }
      case 'thread':
        return this.agents.interrupt(
          carnet.discussions.requireThread(session.id, target.id).agent.id,
        );
      case 'main':
        return this.interruptMain(session);
    }
  }

  async compact(
    reference: string,
    target: ChatTarget = { to: 'main' },
    focus?: string,
  ): Promise<boolean> {
    if (!this.compactAvailable()) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `The ${this.options.harness.id} harness cannot compact`,
      );
    }
    const { carnet, session } = this.resolve(reference);
    switch (target.to) {
      case 'agent':
        return this.agents.compact(carnet.agents.require(session.id, target.name).id, focus);
      case 'all': {
        let compacted = this.live.has(session.id) && (await this.compactMain(session, focus));
        for (const id of this.agents.working(session.id)) {
          compacted = (await this.agents.compact(id, focus)) || compacted;
        }
        return compacted;
      }
      case 'thread':
        throw new ProtocolError(
          ERROR_CODES.NOT_SUPPORTED,
          'A thread cannot be compacted: compact its agent',
        );
      case 'main':
        return this.compactMain(session, focus);
    }
  }

  private async compactMain(session: Session, focus?: string): Promise<boolean> {
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    if (!live.runner.compact) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `The ${this.options.harness.id} harness cannot compact`,
      );
    }
    await live.runner.compact(focus);
    return true;
  }

  private async interruptMain(session: Session): Promise<boolean> {
    const live = this.live.get(session.id);
    if (!live) {
      throw new ProtocolError(
        ERROR_CODES.INVALID_PARAMS,
        `Session ${session.name ?? session.id} is not open in this server: session.resume first`,
      );
    }
    if (live.activity === 'idle') return false;
    await live.runner.interrupt();
    return true;
  }

  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean {
    return this.permissions.resolve(id, allow, reason, answers, scope);
  }

  /** Refuses what would start an agent of a session that is closing. */
  refuseWhileClosing(session: Session): void {
    if (this.closings.has(session.id)) throw closingError(session);
  }

  async close(reference: string): Promise<SessionSummary> {
    const { carnet, session } = this.resolve(reference);
    let closing = this.closings.get(session.id);
    if (!closing) {
      closing = this.stopSession(carnet, session).finally(() => this.closings.delete(session.id));
      this.closings.set(session.id, closing);
    }
    return closing;
  }

  private async stopSession(carnet: Carnet, session: Session): Promise<SessionSummary> {
    const live = this.live.get(session.id);
    if (!live) {
      await this.agents.closeSession(carnet, session.id);
      return this.summarize(carnet, carnet.sessions.require(session.id));
    }
    live.closing ??= (async () => {
      await this.agents.closeSession(carnet, session.id);
      const limit = this.options.closeTimeoutMs ?? 10_000;
      let timer: NodeJS.Timeout | undefined;
      const stopped = await Promise.race([
        live.runner.close().then(
          () => true,
          (error: unknown) => {
            this.options.log(`session ${session.id} close failed: ${(error as Error).message}`);
            return true;
          },
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), limit);
        }),
      ]);
      clearTimeout(timer);
      // A runner that never stops must not keep the session from being sent to or resumed.
      if (!stopped) this.options.log(`session ${session.id} did not stop in ${limit} ms`);
      this.options.log(`session ${session.id} closed`);
      return this.release(carnet, live);
    })();
    return this.summarize(carnet, await live.closing);
  }

  // A permission waiting on a runner is known to this server only.
  summaries(carnet: Carnet, sessions: readonly Session[]): SessionSummary[] {
    const waiting = new Map(
      sessions.map((session) => [session.id, carnet.status.waitingCount(session)]),
    );
    const overlays = new Map(
      sessions.map((session) => [
        session.id,
        {
          permissionPending: this.permissions.pending(session.id),
          agentWaiting: waiting.get(session.id)! > 0,
        },
      ]),
    );
    const states = carnet.sessions.states(sessions, overlays);
    const capabilities = { compact: this.compactAvailable() };
    return sessions.map((session) => {
      const state = states.get(session.id)!;
      return sessionSummary(session, state, {
        ...sessionExtras(session, state, capabilities),
        waitingCount: waiting.get(session.id)!,
      });
    });
  }

  overlays(): Map<string, { permissionPending: boolean }> {
    return new Map([...this.permissions.sessions()].map((id) => [id, { permissionPending: true }]));
  }

  summarize(carnet: Carnet, session: Session): SessionSummary {
    return this.summaries(carnet, [session])[0]!;
  }

  // A live session must be idle: its runner is closed first. One that is not live archives as is.
  async archive(reference: string, purge = false): Promise<SessionSummary> {
    const { carnet, session } = this.resolve(reference);
    const live =
      this.live.has(session.id) || session.status === 'running' || session.attachedTo !== null;
    if (live) {
      const overlay = { permissionPending: this.permissions.pending(session.id) };
      const state = carnet.sessions.states([session], new Map([[session.id, overlay]]));
      if (state.get(session.id)?.activity !== 'idle') {
        throw new RucherError(
          'SESSION_NOT_IDLE',
          `Session ${session.name ?? session.id} is not idle: archive it once it is`,
        );
      }
    }
    if (this.live.has(session.id)) await this.close(session.id);
    const archived = archiveSession(carnet, session.id, { purge });
    setImmediate(() => {
      try {
        gitCleanup(carnet, (line) => this.options.log(line));
      } catch (error) {
        this.options.log(`git cleanup after archive failed: ${(error as Error).message}`);
      }
    });
    return this.summarize(carnet, archived);
  }

  async closeAll(): Promise<void> {
    for (const id of this.ids()) await this.close(id);
    await this.agents.closeAll();
  }
}
