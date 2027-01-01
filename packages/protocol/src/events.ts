import type * as z from 'zod/v4';
import { AgentDoneEventSchema, AgentStatusEventSchema, MainContextEventSchema } from './agents.ts';
import { ApplyBlockedEventSchema, ApplyChangedEventSchema } from './apply.ts';
import { JobEventSchema } from './orchestrator.ts';
import { type Draft, draft, type FinalEvent, finalEvent } from './registry.ts';
import {
  ActionsChangedEventSchema,
  AttentionEventSchema,
  ChangesEventSchema,
  ChatCompactingEventSchema,
  ChatDeltaEventSchema,
  ChatMessageEventSchema,
  ChatProgressEventSchema,
  ChatQueuedEventSchema,
  ChatReasoningEventSchema,
  ChatToolEventSchema,
  ChatWithdrawnEventSchema,
  ContextEventSchema,
  HarnessesChangedEventSchema,
  JobChangedEventSchema,
  JournalAppendedEventSchema,
  LineReceivedEventSchema,
  MachineChangedEventSchema,
  PendingChangedEventSchema,
  PermissionRequestedEventSchema,
  PermissionResolvedEventSchema,
  PromptSuggestionEventSchema,
  ReplyChangedEventSchema,
  SessionChangedEventSchema,
  TurnChangedEventSchema,
  UsageEventSchema,
} from './server.ts';
import { RoomChangedEventSchema } from './room.ts';
import { PresetsChangedEventSchema } from './catalog.ts';
import {
  HarnessLoginEventSchema,
  InstructionsChangedEventSchema,
  SettingsChangedEventSchema,
} from './settings.ts';

// Payloads of events caused by a command carry the command's `actor`. Carnet state (agents, questions,
// findings, discussions, the Main line) reaches clients only through `changes`: an event names only
// what Carnet does not hold.
export const EVENTS = {
  changes: finalEvent(ChangesEventSchema),
  'agent.status': finalEvent(AgentStatusEventSchema),
  'agent.done': finalEvent(AgentDoneEventSchema),
  'main.context': finalEvent(MainContextEventSchema),
  'session.changed': finalEvent(SessionChangedEventSchema),
  'turn.changed': finalEvent(TurnChangedEventSchema),
  'journal.appended': finalEvent(JournalAppendedEventSchema),
  attention: finalEvent(AttentionEventSchema),

  'chat.delta': finalEvent(ChatDeltaEventSchema),
  'chat.progress': finalEvent(ChatProgressEventSchema),
  'chat.message': finalEvent(ChatMessageEventSchema),
  'chat.queued': finalEvent(ChatQueuedEventSchema),
  'chat.withdrawn': finalEvent(ChatWithdrawnEventSchema),
  'chat.compacting': finalEvent(ChatCompactingEventSchema),
  'chat.reasoning': finalEvent(ChatReasoningEventSchema),
  'chat.tool': finalEvent(ChatToolEventSchema),
  'prompt.suggestion': finalEvent(PromptSuggestionEventSchema),
  usage: finalEvent(UsageEventSchema),
  context: finalEvent(ContextEventSchema),

  'permission.requested': finalEvent(PermissionRequestedEventSchema),
  'permission.resolved': finalEvent(PermissionResolvedEventSchema),

  'pending.changed': finalEvent(PendingChangedEventSchema),
  'reply.changed': finalEvent(ReplyChangedEventSchema),
  'line.received': finalEvent(LineReceivedEventSchema),
  'job.changed': finalEvent(JobChangedEventSchema),
  'actions.changed': finalEvent(ActionsChangedEventSchema),
  'job.event': finalEvent(JobEventSchema),
  'apply.changed': finalEvent(ApplyChangedEventSchema),
  'apply.blocked': finalEvent(ApplyBlockedEventSchema),
  'presets.changed': finalEvent(PresetsChangedEventSchema),
  'settings.changed': finalEvent(SettingsChangedEventSchema),
  'instructions.changed': finalEvent(InstructionsChangedEventSchema),
  'harness.login': finalEvent(HarnessLoginEventSchema),
  'machine.changed': finalEvent(MachineChangedEventSchema),
  // Absent on an older server.
  'room.changed': finalEvent(RoomChangedEventSchema),
  // Absent on an older server.
  'harnesses.changed': finalEvent(HarnessesChangedEventSchema),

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
