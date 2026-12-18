import type {
  EventName,
  EventPayload,
  PendingPermission,
  Runner,
  RunnerEvent,
} from '@rucher/protocol';

export type Emit = <E extends EventName>(event: E, payload: EventPayload<E>) => void;

// agent: the agent's name; undefined for the session's main.
interface Held extends PendingPermission {
  session: string;
  agent: string | undefined;
  runner: Runner;
}

function from(session: string, agent: string | undefined) {
  return agent === undefined ? { session } : { session, agent };
}

/** The permission questions every runner of the server waits on, answered by id from any client. */
export class Permissions {
  private readonly held = new Map<string, Held>();

  constructor(private readonly emit: Emit) {}

  of(session: string, agent: string | undefined): PendingPermission[] {
    return [...this.held.values()]
      .filter((held) => held.session === session && held.agent === agent)
      .map(({ id, tool, input, reason }) => ({
        id,
        tool,
        input,
        ...(reason === undefined ? {} : { reason }),
      }));
  }

  request(
    runner: Runner,
    session: string,
    agent: string | undefined,
    event: Extract<RunnerEvent, { type: 'permission' }>,
  ): void {
    const { type: _type, ...permission } = event;
    this.held.set(event.id, { ...permission, session, agent, runner });
    this.emit('permission.requested', { ...from(session, agent), ...permission });
  }

  cancel(id: string): void {
    const held = this.held.get(id);
    if (!held) return;
    this.held.delete(id);
    this.emit('permission.resolved', { ...from(held.session, held.agent), id, decision: 'deny' });
  }

  resolve(id: string, allow: boolean, reason?: string): boolean {
    const held = this.held.get(id);
    if (!held || !held.runner.resolvePermission(id, allow, reason)) return false;
    this.held.delete(id);
    this.emit('permission.resolved', {
      ...from(held.session, held.agent),
      id,
      decision: allow ? 'allow' : 'deny',
    });
    return true;
  }

  // A runner that stopped answers nothing more.
  forget(runner: Runner): void {
    for (const [id, held] of this.held) if (held.runner === runner) this.held.delete(id);
  }
}

/** Sends a runner's stream to clients; false for the events its owner handles itself. */
export function forwardStream(
  emit: Emit,
  session: string,
  agent: string | undefined,
  event: RunnerEvent,
): boolean {
  const source = from(session, agent);
  switch (event.type) {
    case 'delta':
      emit('chat.delta', { ...source, messageId: event.messageId, text: event.text });
      return true;
    case 'message':
      emit('chat.message', {
        ...source,
        messageId: event.messageId,
        role: event.role,
        text: event.text,
      });
      return true;
    case 'reasoning': {
      const { type: _type, ...reasoning } = event;
      emit('chat.reasoning', { ...source, ...reasoning });
      return true;
    }
    case 'tool': {
      const { type: _type, ...tool } = event;
      emit('chat.tool', { ...source, ...tool });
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
