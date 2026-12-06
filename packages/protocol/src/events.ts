import type * as z from 'zod/v4';
import { type Draft, draft, type FinalEvent } from './registry.ts';

const A2 = 'core-api (A2)';

// Payloads of events caused by a command carry the command's `actor`.
export const EVENTS = {
  changes: draft('changes-feed (A3)', ['cursor', 'entities']),
  'agent.status': draft(`v16, ${A2}`),
  'agent.done': draft('kinds-registry (A4)', ['produced', 'recommendedThen']),
  'session.changed': draft(A2),
  'table.changed': draft(A2),
  'turn.changed': draft(A2),
  'note.changed': draft(A2),
  'journal.appended': draft(A2),
  'question.added': draft(`v16, ${A2}`),
  'discussion.changed': draft(`v16, ${A2}`),

  'chat.delta': draft('server step 2'),
  'chat.message': draft('server step 2'),
  'chat.tool': draft('server step 2'),
  usage: draft('server step 2'),

  'permission.requested': draft('server step 4'),
  'permission.resolved': draft('server step 4'),

  'pilot.state': draft('server step 10', ['session', 'state', 'budget']),
  'pilot.escalated': draft('server step 10', ['session', 'item', 'reason']),
  'pilot.done': draft('server step 10', ['session', 'summary']),

  'task.state': draft('server step 11', ['task', 'state', 'result']),
} as const satisfies Record<string, FinalEvent | Draft>;

export type Events = typeof EVENTS;
export type EventName = keyof Events;

export function isEventName(name: string): name is EventName {
  return Object.hasOwn(EVENTS, name);
}

export type EventPayload<E extends EventName> =
  Events[E] extends FinalEvent<infer P> ? z.output<P> : unknown;
