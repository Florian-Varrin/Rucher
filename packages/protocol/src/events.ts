import type * as z from 'zod/v4';
import { type Draft, draft, type FinalEvent, finalEvent } from './registry.ts';
import {
  ChangesEventSchema,
  ChatDeltaEventSchema,
  ChatMessageEventSchema,
  ChatReasoningEventSchema,
  ChatToolEventSchema,
  JournalAppendedEventSchema,
  PermissionRequestedEventSchema,
  PermissionResolvedEventSchema,
  SessionChangedEventSchema,
  TurnChangedEventSchema,
  UsageEventSchema,
} from './server.ts';

const A2 = 'core-api (A2)';

// Payloads of events caused by a command carry the command's `actor`.
export const EVENTS = {
  changes: finalEvent(ChangesEventSchema),
  'agent.status': draft(`v16, ${A2}`),
  'agent.done': draft('kinds-registry (A4)', ['produced', 'recommendedThen']),
  'session.changed': finalEvent(SessionChangedEventSchema),
  'table.changed': draft(A2),
  'turn.changed': finalEvent(TurnChangedEventSchema),
  'note.changed': draft(A2),
  'journal.appended': finalEvent(JournalAppendedEventSchema),
  'question.added': draft(`v16, ${A2}`),
  'discussion.changed': draft(`v16, ${A2}`),

  'chat.delta': finalEvent(ChatDeltaEventSchema),
  'chat.message': finalEvent(ChatMessageEventSchema),
  'chat.reasoning': finalEvent(ChatReasoningEventSchema),
  'chat.tool': finalEvent(ChatToolEventSchema),
  usage: finalEvent(UsageEventSchema),

  'permission.requested': finalEvent(PermissionRequestedEventSchema),
  'permission.resolved': finalEvent(PermissionResolvedEventSchema),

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
