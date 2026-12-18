import {
  type Carnet,
  type CarnetStore,
  listWorkspaces,
  prepareServerNew,
  prepareServerResume,
  type ServerStart,
  type Session,
  type SessionKind,
} from '@rucher/core';
import {
  type Effort,
  ERROR_CODES,
  HARNESS_IDS,
  type EventName,
  type EventPayload,
  type Harness,
  type HarnessId,
  type InterfaceId,
  type PendingPermission,
  ProtocolError,
  RucherError,
  type Runner,
  type RunnerInfo,
  type SessionSummary,
} from '@rucher/protocol';
import type { Tokens } from './tokens.ts';

export type Emit = <E extends EventName>(event: E, payload: EventPayload<E>) => void;

interface Live {
  session: string;
  runner: Runner;
  token: string;
  activity: RunnerInfo['activity'];
  // Set from the close request until the runner has stopped: its late events are dropped.
  closing?: Promise<Session>;
  // A new session whose runner has sent nothing yet: if it fails now, nothing is kept.
  unstarted: boolean;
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
  closeTimeoutMs?: number | undefined;
}

export function sessionSummary(session: Session): SessionSummary {
  return {
    id: session.id,
    name: session.name,
    workspace: session.workspace,
    kind: session.kind,
    status: session.status,
    interface: session.interface as InterfaceId,
    mode: session.mode,
    harness:
      session.harness && (HARNESS_IDS as readonly string[]).includes(session.harness)
        ? (session.harness as HarnessId)
        : null,
    model: session.model,
    attachedTo: session.attachedTo,
  };
}

function refuseClosing(live: Live, session: Session): void {
  if (!live.closing) return;
  throw new ProtocolError(
    ERROR_CODES.INVALID_PARAMS,
    `Session ${session.name ?? session.id} is closing: session.resume once it is closed`,
  );
}

// The sessions this server drives: one runner per session, its main.
export class Runners {
  private readonly live = new Map<string, Live>();
  private readonly permissions = new Map<string, PendingPermission & { session: string }>();

  constructor(private readonly options: RunnersOptions) {}

  get size(): number {
    return this.live.size;
  }

  ids(): string[] {
    return [...this.live.keys()];
  }

  sessions(): { id: string; name: string | null }[] {
    return this.ids().map((id) => ({ id, name: this.resolve(id).session.name }));
  }

  info(): RunnerInfo[] {
    return [...this.live.values()].map((live) => ({
      session: live.session,
      agent: null,
      harness: this.options.harness.id,
      activity: live.activity,
      permissions: [...this.permissions.values()]
        .filter((permission) => permission.session === live.session)
        .map(({ session: _session, ...permission }) => permission),
    }));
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
      env: this.options.env,
    });
    return this.start(carnet, start, true, params.effort);
  }

  resume(reference: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const live = this.live.get(session.id);
    if (live) {
      refuseClosing(live, session);
      return sessionSummary(session);
    }
    return this.start(carnet, prepareServerResume(carnet, session, this.options.env), false);
  }

  // created: the row was made for this start, so a failure leaves nothing behind.
  private start(
    carnet: Carnet,
    start: ServerStart,
    created: boolean,
    effort?: Effort,
  ): SessionSummary {
    const { harness, tokens } = this.options;
    const { session } = start;
    // Refused while an interactive process or another server holds it.
    const attached = carnet.sessions.attach(session.id, { kind: 'server' });
    const token = tokens.mint({ session: session.id, agent: null });
    const opts = {
      cwd: start.cwd,
      dirs: start.dirs,
      ...(session.model ? { model: session.model } : {}),
      ...(effort ? { effort } : {}),
      sessionId: session.id,
      systemAppend: start.systemAppend,
      env: {
        RUCHER_SESSION_ID: session.id,
        ...(session.name ? { RUCHER_SESSION_NAME: session.name } : {}),
      },
      mcp: { url: this.options.mcpUrl(), token },
      access: 'main' as const,
      roots: start.roots,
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
      session: session.id,
      runner,
      token,
      activity: 'idle',
      unstarted: created,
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
    return sessionSummary(attached);
  }

  private async consume(carnet: Carnet, live: Live): Promise<void> {
    const { emit } = this.options;
    const session = live.session;
    try {
      for await (const event of live.runner.events()) {
        live.unstarted = false;
        if (live.closing) continue;
        switch (event.type) {
          case 'delta':
            emit('chat.delta', { session, messageId: event.messageId, text: event.text });
            break;
          case 'message':
            emit('chat.message', {
              session,
              messageId: event.messageId,
              role: event.role,
              text: event.text,
            });
            break;
          case 'reasoning': {
            const { type: _type, ...reasoning } = event;
            emit('chat.reasoning', { session, ...reasoning });
            break;
          }
          case 'tool': {
            const { type: _type, ...tool } = event;
            emit('chat.tool', { session, ...tool });
            break;
          }
          case 'permission': {
            const { type: _type, ...permission } = event;
            this.permissions.set(event.id, { session, ...permission });
            emit('permission.requested', { session, ...permission });
            break;
          }
          case 'permission-cancelled':
            if (this.permissions.delete(event.id)) {
              emit('permission.resolved', { session, id: event.id, decision: 'deny' });
            }
            break;
          case 'activity':
            live.activity = event.activity;
            if (event.activity === 'working') carnet.turn.start(session);
            else carnet.turn.wait(session);
            this.options.changed();
            break;
          case 'usage': {
            const { type: _type, ...usage } = event;
            emit('usage', { session, ...usage });
            break;
          }
          case 'error':
            this.options.log(`session ${session} error: ${event.message}`);
            break;
          case 'compacted':
            this.options.log(`session ${session} compacted (${event.trigger})`);
            break;
          case 'turn-end':
            live.activity = 'idle';
            if (event.reason === 'failed') carnet.turn.fail(session);
            else carnet.turn.end(session);
            this.options.changed();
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

  private release(carnet: Carnet, live: Live, discard = false): Session {
    this.live.delete(live.session);
    this.options.tokens.revoke(live.token);
    for (const [id, permission] of this.permissions) {
      if (permission.session === live.session) this.permissions.delete(id);
    }
    const released = carnet.sessions.detachServer(live.session);
    try {
      if (discard) carnet.sessions.discard(live.session);
    } catch (error) {
      this.options.log(`session ${live.session} not removed: ${(error as Error).message}`);
    }
    this.options.changed();
    return released;
  }

  async send(reference: string, text: string): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    live.activity = 'working';
    carnet.turn.start(session.id);
    this.options.changed();
    await live.runner.send({ text });
    return true;
  }

  async interrupt(reference: string): Promise<boolean> {
    const { session } = this.resolve(reference);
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

  resolvePermission(id: string, allow: boolean, reason?: string): boolean {
    const session = this.permissions.get(id)?.session;
    const live = session === undefined ? undefined : this.live.get(session);
    if (!session || !live) return false;
    if (!live.runner.resolvePermission(id, allow, reason)) return false;
    this.permissions.delete(id);
    this.options.emit('permission.resolved', { session, id, decision: allow ? 'allow' : 'deny' });
    return true;
  }

  async close(reference: string): Promise<SessionSummary> {
    const { carnet, session } = this.resolve(reference);
    const live = this.live.get(session.id);
    if (!live) return sessionSummary(session);
    live.closing ??= (async () => {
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
    return sessionSummary(await live.closing);
  }

  async closeAll(): Promise<void> {
    for (const id of this.ids()) await this.close(id);
  }
}
