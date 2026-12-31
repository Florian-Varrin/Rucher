import { randomUUID } from 'node:crypto';
import {
  type AskedPermission,
  attentionNotice,
  type Carnet,
  compactedLabel,
  compactionFailedLabel,
  permissionModeSetting,
  type PermissionVerdict,
  type ServerToolCall,
  pastCompactAbove,
} from '@rucher/core';
import type {
  ContextGauge,
  ContextGaugeView,
  EventName,
  EventPayload,
  Harness,
  PendingPermission,
  PermissionScope,
  Runner,
  RunnerEvent,
} from '@rucher/protocol';

export type Emit = <E extends EventName>(event: E, payload: EventPayload<E>) => void;

/** A runner's Carnet agent; undefined for the session's main. */
export interface RunnerAgent {
  id: number;
  name: string;
}

/** The profile's permission mode, or `default` when the harness lacks it. */
export function harnessPermissionMode(
  carnet: Carnet,
  harness: Harness,
  log: (line: string) => void,
): string {
  const mode = permissionModeSetting(carnet);
  if (harness.capabilities.permissionModes.includes(mode)) return mode;
  log(`the ${harness.id} harness has no ${mode} permission mode: using default`);
  return 'default';
}

export interface PermissionPolicy {
  journal(call: ServerToolCall, verdict: PermissionVerdict): void;
}

interface Held extends PendingPermission {
  session: string;
  agent: RunnerAgent | undefined;
  runner: Asker;
  askedAt: number;
  at: string;
}

// Who takes the answer; `cancelled` when the question goes without one.
export type Asker = Pick<Runner, 'resolvePermission'> & { cancelled?(): void };

function from(session: string, agent: string | undefined) {
  return agent === undefined ? { session } : { session, agent };
}

function callOf(session: string, agent: RunnerAgent | undefined, tool: string, input: unknown) {
  return { session, ...(agent ? { agent: agent.id } : {}), tool, input };
}

/**
 * The permission questions every runner of the server waits on: any client answers by id. Each answer is journaled.
 */
export class Permissions {
  private readonly held = new Map<string, Held>();

  constructor(
    private readonly emit: Emit,
    private readonly policy: PermissionPolicy,
    private readonly log: (line: string) => void,
    private readonly sessionName: (session: string) => string,
  ) {}

  of(session: string, agent: string | undefined): PendingPermission[] {
    return [...this.held.values()]
      .filter((held) => held.session === session && held.agent?.name === agent)
      .map(
        ({
          id,
          tool,
          line,
          category,
          target,
          act,
          args,
          raw,
          toolCallId,
          question,
          reason,
          cause,
          sessionGrants,
        }) => ({
          id,
          tool,
          line,
          category,
          ...(target === undefined ? {} : { target }),
          ...(act === undefined ? {} : { act }),
          ...(args === undefined ? {} : { args }),
          raw,
          toolCallId,
          ...(question === undefined ? {} : { question }),
          ...(reason === undefined ? {} : { reason }),
          ...(cause === undefined ? {} : { cause }),
          ...(sessionGrants === undefined ? {} : { sessionGrants }),
        }),
      );
  }

  // Those of the session and its agents, in the order asked.
  asked(session: string): AskedPermission[] {
    return [...this.held.values()]
      .filter((held) => held.session === session)
      .map(({ session: _session, agent, runner: _runner, askedAt: _askedAt, ...permission }) => ({
        ...permission,
        agent: agent?.name ?? null,
      }));
  }

  // Any held permission of the session, its agents included.
  pending(session: string): boolean {
    return [...this.held.values()].some((held) => held.session === session);
  }

  sessions(): Set<string> {
    return new Set([...this.held.values()].map((held) => held.session));
  }

  request(
    runner: Asker,
    session: string,
    agent: RunnerAgent | undefined,
    event: Extract<RunnerEvent, { type: 'permission' }>,
  ): void {
    const { type: _type, ...permission } = event;
    const askedAt = performance.now();
    this.emit('permission.requested', { ...from(session, agent?.name), ...permission });
    const at = new Date().toISOString();
    this.held.set(event.id, { ...permission, session, agent, runner, askedAt, at });
    const who = agent?.name ?? this.sessionName(session);
    const asking = event.question !== undefined || event.tool === 'AskUserQuestion';
    this.emit('attention', {
      ...from(session, agent?.name),
      reason: asking ? 'question' : 'permission',
      ...attentionNotice(
        asking ? 'question' : 'permission',
        asking ? who : `${who} · ${event.tool}`,
      ),
    });
  }

  cancel(id: string): void {
    const held = this.held.get(id);
    if (!held) return;
    this.held.delete(id);
    held.runner.cancelled?.();
    this.emit('permission.resolved', {
      ...from(held.session, held.agent?.name),
      id,
      decision: 'deny',
    });
  }

  resolve(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean {
    const held = this.held.get(id);
    const granted = allow ? scope : undefined;
    if (!held || !held.runner.resolvePermission(id, allow, reason, answers, granted)) return false;
    this.held.delete(id);
    this.journal(callOf(held.session, held.agent, held.tool, held.raw), {
      decision: allow ? 'allow' : 'deny',
      actor: 'human',
      ...(reason === undefined ? {} : { reason }),
      ...(answers === undefined ? {} : { answers }),
      ...(granted === undefined ? {} : { scope: granted }),
      latencyMs: Math.round(performance.now() - held.askedAt),
    });
    this.emit('permission.resolved', {
      ...from(held.session, held.agent?.name),
      id,
      decision: allow ? 'allow' : 'deny',
      ...(granted === undefined ? {} : { scope: granted }),
      by: { kind: 'client' },
    });
    return true;
  }

  // The answer stands even when its journal line fails.
  private journal(call: ServerToolCall, verdict: PermissionVerdict): void {
    try {
      this.policy.journal(call, verdict);
    } catch (error) {
      this.log(`permission ${call.tool} not journaled: ${(error as Error).message}`);
    }
  }

  // A runner that stopped answers nothing more.
  forget(runner: Runner): void {
    for (const [id, held] of this.held) {
      if (held.runner !== runner) continue;
      this.held.delete(id);
      this.emit('permission.resolved', {
        ...from(held.session, held.agent?.name),
        id,
        decision: 'deny',
      });
    }
  }
}

/** Compaction is suggested past compactAbove % of the harness's threshold. */
export function gaugeView(gauge: ContextGauge, compactAbove?: number): ContextGaugeView {
  return {
    tokens: gauge.tokens,
    ...(gauge.compactAt === undefined ? {} : { compactAt: gauge.compactAt }),
    ...(gauge.window === undefined ? {} : { window: gauge.window }),
    autoCompact: gauge.autoCompact,
    compactSuggested:
      gauge.compactAt !== undefined &&
      pastCompactAbove(gauge.tokens, gauge.compactAt, compactAbove),
  };
}

/** Sends a runner's stream to clients; false for the events its owner handles itself. */
export function forwardStream(
  emit: Emit,
  session: string,
  agent: string | undefined,
  event: RunnerEvent,
  thread?: number,
): boolean {
  const source = from(session, agent);
  const chat = thread === undefined ? source : { ...source, thread };
  switch (event.type) {
    case 'delta':
      emit('chat.delta', { ...chat, messageId: event.messageId, text: event.text });
      return true;
    case 'message':
      emit('chat.message', {
        ...chat,
        messageId: event.messageId,
        role: event.role,
        text: event.text,
      });
      return true;
    case 'reasoning': {
      const { type: _type, ...reasoning } = event;
      emit('chat.reasoning', { ...chat, ...reasoning });
      return true;
    }
    case 'tool': {
      const { type: _type, ...tool } = event;
      emit('chat.tool', { ...chat, ...tool });
      return true;
    }
    case 'usage': {
      const { type: _type, ...usage } = event;
      emit('usage', { ...source, ...usage });
      return true;
    }
    default:
      return false;
  }
}

export interface CompactionState {
  compacting?: boolean;
}

export interface SuggestionState {
  // The next message the harness proposes, while no newer message or turn started.
  suggestion?: string;
}

/** Records the proposed next message, or withdraws it, and tells clients when that changes. */
export function setSuggestion(
  emit: Emit,
  live: SuggestionState,
  session: string,
  text: string | null,
): void {
  if ((live.suggestion ?? null) === text) return;
  if (text === null) delete live.suggestion;
  else live.suggestion = text;
  emit('prompt.suggestion', { session, text });
}

export interface ProgressState {
  // Whose progress clients still show.
  writing?: { session: string; agent?: string; thread?: number };
}

export function endProgress(emit: Emit, live: ProgressState): void {
  if (!live.writing) return;
  emit('chat.progress', { ...live.writing, doing: null });
  delete live.writing;
}

export function forwardProgress(
  emit: Emit,
  live: ProgressState,
  session: string,
  agent: string | undefined,
  { type: _type, ...progress }: Extract<RunnerEvent, { type: 'progress' }>,
  thread?: number,
): void {
  if (progress.doing === null) return endProgress(emit, live);
  live.writing = { ...from(session, agent), ...(thread === undefined ? {} : { thread }) };
  emit('chat.progress', { ...live.writing, ...progress });
}

/** Records whether a runner compacts, and tells clients when that changes. */
export function setCompacting(
  emit: Emit,
  live: CompactionState,
  session: string,
  agent: string | undefined,
  active: boolean,
): void {
  if ((live.compacting ?? false) === active) return;
  live.compacting = active;
  emit('chat.compacting', { ...from(session, agent), active });
}

/** A compaction as clients see it: its state, then the line it leaves in the conversation. */
export function forwardCompaction(
  emit: Emit,
  live: CompactionState,
  session: string,
  agent: string | undefined,
  event: Extract<RunnerEvent, { type: 'compacting' | 'compacted' }>,
  thread?: number,
): void {
  setCompacting(emit, live, session, agent, event.type === 'compacting' && event.active);
  const line =
    event.type === 'compacted'
      ? { messageId: event.id, text: compactedLabel(event) }
      : event.error === undefined
        ? undefined
        : { messageId: randomUUID(), text: compactionFailedLabel(event.error) };
  if (!line) return;
  emit('chat.message', {
    ...from(session, agent),
    ...(thread === undefined ? {} : { thread }),
    ...line,
    role: 'user',
    kind: 'event',
  });
}

/** Whether the model itself did something: what a harness writes on its own is no sign. */
export function isWorkSign(event: RunnerEvent): boolean {
  switch (event.type) {
    case 'delta':
    case 'reasoning':
    case 'permission':
      return true;
    case 'tool':
      return event.status === 'started';
    case 'message':
      return event.role === 'assistant' && !event.synthetic;
    default:
      return false;
  }
}

/** Follows the calls under way; false when the event changes nothing to them. */
export function noteTools(tools: Set<string>, event: RunnerEvent): boolean {
  if (event.type === 'turn-end') tools.clear();
  else if (event.type !== 'tool') return false;
  else if (event.status === 'started') tools.add(event.id);
  else tools.delete(event.id);
  return true;
}
