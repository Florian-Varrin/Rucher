import * as z from 'zod/v4';
import { JobStepViewSchema, StepProblemSchema, UndrawnStepSchema } from './step.ts';
import { PendingEntrySchema, PendingItemSchema, ReplyLineSchema } from './pending.ts';
import { HARNESS_IDS } from './run.ts';
import {
  ChangeSchema,
  ContextGaugeSchema,
  HarnessInfoSchema,
  MachineStateSchema,
  ToolFields,
  PermissionCauseSchema,
  PermissionQuestionSchema,
  PermissionScopeSchema,
  SessionGrantsSchema,
  RunnerInfoSchema,
  SessionKindSchema,
  SessionSummarySchema,
  StatusViewSchema,
  ToolCategorySchema,
  HarnessChoiceSchema,
  HarnessModelSchema,
} from './state.ts';

// The schemas of the server's methods and events: sessions of interface `rucher`, their
// main, and the state pushed to clients.

import { EffortSchema } from './effort.ts';
import { RoomViewSchema } from './room.ts';

export { EFFORTS, EffortSchema, isEffort, modelNamed } from './effort.ts';

const session = z.string().min(1);

export const StateSnapshotParamsSchema = z.object({ workspace: z.string().min(1).optional() });
export const StateSnapshotResultSchema = z.object({
  at: z.string(),
  // The changes feed position the snapshot was read at: subscribe from it.
  seq: z.number().int().nonnegative(),
  workspaces: z.array(StatusViewSchema),
  runners: z.array(RunnerInfoSchema),
  harnesses: z.array(HarnessInfoSchema),
  // Absent while the machine is calm, and on an older server.
  machine: MachineStateSchema.optional(),
  // Absent where no points are followed, and on an older server.
  room: RoomViewSchema.optional(),
});

// Without `machine` once calm again.
export const MachineChangedEventSchema = z.object({ machine: MachineStateSchema.optional() });

export const StateSubscribeParamsSchema = z.object({
  since: z.number().int().nonnegative().optional(),
});
// resync: changes after `since` were purged, so the client rebuilds from a new state.snapshot.
// Otherwise the changes after `since` follow this result in one `changes` batch, then live ones.
export const StateSubscribeResultSchema = z.object({
  seq: z.number().int().nonnegative(),
  resync: z.boolean(),
});

export const WorkspaceListResultSchema = z.object({
  workspaces: z.array(
    z.object({ name: z.string(), runDirectory: z.string(), repos: z.array(z.string()) }),
  ),
});

export const SessionListParamsSchema = z.object({
  workspace: z.string().min(1).optional(),
  all: z.boolean().optional(),
});
export const SessionListResultSchema = z.object({ sessions: z.array(SessionSummarySchema) });

export const SessionCreateParamsSchema = z.object({
  workspace: z.string().min(1),
  name: z.string().min(1).optional(),
  kind: SessionKindSchema,
  // Kept by the session; else the config's default run.
  harness: z.enum(HARNESS_IDS).optional(),
  model: z.string().min(1).optional(),
  effort: EffortSchema.optional(),
});

export const SessionChoicesParamsSchema = SessionCreateParamsSchema.pick({
  workspace: true,
  harness: true,
  model: true,
  effort: true,
});
// What a session created with these values would run on, and what it can be given instead.
export const SessionChoicesResultSchema = z.object({
  harness: z.enum(HARNESS_IDS),
  // Null: the harness's own.
  model: z.string().nullable(),
  effort: EffortSchema.nullable(),
  models: z.array(HarnessModelSchema),
  // Those the model takes; empty when none is known.
  efforts: z.array(EffortSchema),
  // The sent values the harness this would run on does not take.
  unheld: z.array(z.enum(['model', 'effort'])).optional(),
  harnesses: z.array(HarnessChoiceSchema),
});

export const SessionRefParamsSchema = z.object({ session });

// confirmed: go on although a turn or agents are running.
export const SessionDetachParamsSchema = SessionRefParamsSchema.extend({
  confirmed: z.boolean().optional(),
});

export const SessionArchiveParamsSchema = SessionRefParamsSchema.extend({
  purge: z.boolean().optional(),
});

export const SessionRenameParamsSchema = SessionRefParamsSchema.extend({
  name: z.string().trim().min(1),
});

const jobRef = { session, job: z.number().int().positive() };
export const JobRenameParamsSchema = z.object({ ...jobRef, title: z.string() });
export const JobRenameResultSchema = z.object({
  job: z.object({ id: z.number().int().positive(), title: z.string() }),
});
export const JobShowParamsSchema = z.object(jobRef);
export const JobShowResultSchema = z.object({
  title: z.string(),
  // Each with its `live`.
  steps: z.array(JobStepViewSchema),
});
export const CommandStartParamsSchema = z.object({ key: z.string().min(1) });
export const CommandStartResultSchema = z.object({
  started: z.boolean(),
  // Why it did not start.
  reason: z.string().optional(),
  warning: z.string().optional(),
});
export const JobStopParamsSchema = z.object(jobRef);
export const JobDoneParamsSchema = z.object({
  ...jobRef,
  summary: z.string().optional(),
  commit: z.boolean().optional(),
  // Of what the user was shown: a commit of anything else asks again.
  stamp: z.string().optional(),
});
// Refused with what is missing; this is the end as recorded.
export const JobDoneResultSchema = z.object({ summary: z.string() });
export const JobStopResultSchema = z.object({
  // The agents whose turn was interrupted: they stay open.
  interrupted: z.array(z.string()),
  // Forks of the job that still start when the main's turn ends.
  waiting: z.array(z.string()).optional(),
  // Interrupted agents a queued message puts back to work.
  goesOn: z.array(z.string()).optional(),
});

/** Starts again a step that is blocked, or sets a step aside so those waiting for it go on. */
export const JobStepParamsSchema = z.object({
  ...jobRef,
  step: z.string().min(1),
  action: z.enum(['start', 'skip']),
});
export const JobStepResultSchema = z.object({});
/** Lets the steps of a job stopped by hand start again. */
export const JobResumeParamsSchema = z.object(jobRef);
export const JobResumeResultSchema = z.object({});

export const FindParamsSchema = z
  .object({
    question: z.string().min(1),
    workspace: z.string().min(1).optional(),
    all: z.boolean().optional(),
    limit: z.number().int().positive().optional(),
  })
  .refine((params) => params.workspace !== undefined || params.all === true, {
    message: 'find needs a workspace or all',
  });
export const FindResultSchema = z.object({
  sessions: z.array(
    z.object({
      session: SessionSummarySchema,
      hits: z.array(
        z.object({
          source: z.string(),
          title: z.string(),
          snippet: z.string(),
          at: z.string(),
          // The agent it comes from. Absent for the session's own, and on an older server.
          agent: z.string().optional(),
        }),
      ),
      partial: z.boolean(),
    }),
  ),
});

// What a read of the harnesses changed: the whole of `harnesses`.
export const HarnessesChangedEventSchema = z.object({
  harnesses: z.array(HarnessInfoSchema),
});

// takeOver: a detached session of a terminal interface on the server's harness moves to the server.
export const SessionResumeParamsSchema = SessionRefParamsSchema.extend({
  takeOver: z.boolean().optional(),
});

export const ChatTargetSchema = z.discriminatedUnion('to', [
  z.object({ to: z.literal('main') }),
  z.object({ to: z.literal('all') }),
  z.object({ to: z.literal('agent'), name: z.string().min(1) }),
  z.object({ to: z.literal('thread'), id: z.number().int().positive() }),
]);

export const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const CHAT_IMAGES_MAX = 5;
export const CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
// Under the 16 MiB line limit once base64 and JSON framing are added.
export const CHAT_IMAGES_MAX_TOTAL_BYTES = 10 * 1024 * 1024;

const base64Bytes = (data: string): number =>
  Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

export const ChatImageSchema = z.object({
  mediaType: z.enum(CHAT_IMAGE_TYPES),
  data: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .refine((data) => base64Bytes(data) <= CHAT_IMAGE_MAX_BYTES, {
      message: `an image is at most ${CHAT_IMAGE_MAX_BYTES} bytes`,
    }),
  // The number its mark has in the sender's text, 1 and up in order when absent.
  number: z.number().int().positive().optional(),
});
export type ChatImage = z.infer<typeof ChatImageSchema>;

const chatImages = z.array(ChatImageSchema).max(CHAT_IMAGES_MAX).optional();

const imagesInAll: [
  (params: { images?: ChatImage[] | undefined }) => boolean,
  { message: string; path: string[] },
] = [
  (params: { images?: ChatImage[] | undefined }) =>
    (params.images ?? []).reduce((total, image) => total + base64Bytes(image.data), 0) <=
    CHAT_IMAGES_MAX_TOTAL_BYTES,
  { message: `images are at most ${CHAT_IMAGES_MAX_TOTAL_BYTES} bytes in all`, path: ['images'] },
];

const textOrImages: [
  (params: { text: string; images?: ChatImage[] | undefined }) => boolean,
  { message: string; path: string[] },
] = [
  (params: { text: string; images?: ChatImage[] | undefined }) =>
    params.text.length > 0 || (params.images?.length ?? 0) > 0,
  { message: 'text may be empty only with images', path: ['text'] },
];

export const ChatSendParamsSchema = z
  .object({
    session,
    target: ChatTargetSchema,
    text: z.string(),
    images: chatImages,
    // The id its events carry, so the sender knows its own; the server makes one when absent.
    messageId: z.uuid().optional(),
    // During a turn: wait for it to end, or join it.
    mode: z.enum(['queue', 'steer']).default('queue'),
  })
  .refine(...imagesInAll)
  .refine(...textOrImages);
export type ChatSendParams = z.infer<typeof ChatSendParamsSchema>;
// queued: it waits for the turn to end. forced: it waits to be read within the turn.
export const ChatSendResultSchema = z.object({
  accepted: z.boolean(),
  messageId: z.string(),
  state: z.enum(['sent', 'queued', 'forced']),
});

export const ChatEditParamsSchema = z
  .object({ session, messageId: z.string().min(1), text: z.string(), images: chatImages })
  .refine(...imagesInAll)
  .refine(...textOrImages);
// False once the message no longer waits in the queue.
export const ChatEditResultSchema = z.object({ edited: z.boolean() });

// When a waiting message of the session is sent: once the turn ends, after the running call
// without cutting it, or at once by cutting the turn.
export const SendMomentSchema = z.enum(['turn', 'call', 'now']);
export type SendMoment = z.infer<typeof SendMomentSchema>;
export const ChatMomentParamsSchema = z.object({
  session,
  messageId: z.string().min(1),
  moment: SendMomentSchema,
});
// Why the message keeps the moment it had, as a sentence; absent once it has the one asked.
export const ChatMomentResultSchema = z.object({ refused: z.string().optional() });

export const SendTimingSchema = z.object({
  chosen: SendMomentSchema,
  // The one a single gesture moves to; absent when no other is possible.
  next: SendMomentSchema.optional(),
  options: z.array(
    z.object({
      moment: SendMomentSchema,
      label: z.string(),
      // Why it cannot be chosen.
      unavailable: z.string().optional(),
    }),
  ),
});
export type SendTiming = z.infer<typeof SendTimingSchema>;

// Without a message, the first queued one.
export const ChatForceParamsSchema = z.object({ session, messageId: z.string().min(1).optional() });
export const ChatForceResultSchema = z.object({
  state: z.enum(['forced', 'interrupted', 'none']),
});

export const ChatInterruptParamsSchema = z.object({ session, target: ChatTargetSchema });
export const ChatInterruptResultSchema = z.object({ interrupted: z.boolean() });

// `agent` as the message's events carry it: absent for the main.
export const ChatWithdrawParamsSchema = z.object({
  session,
  agent: z.string().min(1).optional(),
  messageId: z.string().min(1),
});
// False when the model has read it, or is about to.
export const ChatWithdrawResultSchema = z.object({ withdrawn: z.boolean() });

export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  ...ToolFields,
  status: z.enum(['started', 'done', 'failed']),
  output: z.unknown().optional(),
  error: z.string().optional(),
});

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.string().nullable(),
  // When it was sent, for one that waited in the session's queue: `at` is when it was read.
  sentAt: z.string().optional(),
  // `event`: a line the harness injected. `job`: the place of a job's line, told whole in `jobs`
  // under the same id. `reply`: what a reply of the supervisor did, in `reply`. The last two are
  // merged in by time on the main's history.
  kind: z.enum(['event', 'job', 'reply']).optional(),
  reply: ReplyLineSchema.optional(),
  // What the session read about a `reply` line, or on the event that woke it; null or absent until
  // it has.
  received: z.object({ at: z.string(), text: z.string() }).nullable().optional(),
  // The message's id in the live stream, when the entry's is another one.
  ref: z.string().min(1).optional(),
  // The model's summarized thinking before this entry, and how long it took.
  reasoning: z.string().optional(),
  reasoningMs: z.number().int().nonnegative().optional(),
  // Lines the server gave the main with this message, without the tag around them.
  context: z.array(z.string()),
  // Tool calls the entry made, whole.
  tools: z.array(ToolCallSchema).optional(),
});

// A message sent while its runner works, that the model has not read yet.
export const QueuedMessageSchema = z.object({
  messageId: z.string(),
  // As the conversation will show it: an `[image]` line for each image without a mark.
  text: z.string(),
  // How many images it carries, when it has some.
  images: z.number().int().positive().optional(),
  // The number of its first image; the others follow it.
  firstImage: z.number().int().positive().optional(),
  at: z.string(),
  // forced: it goes into the running turn.
  state: z.enum(['queued', 'forced']),
  // The line of a text the server sent on its own; such a message cannot be edited.
  label: z.string().optional(),
  // The session's queue only.
  timing: SendTimingSchema.optional(),
  // A message the server wrote on its own, told in words; a client without it shows `label`.
  notice: z
    .object({
      title: z.string(),
      text: z.string(),
      details: z.object({ label: z.string(), text: z.string() }).optional(),
      removal: z.string(),
    })
    .optional(),
});
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

export const ChatHistoryParamsSchema = z
  .object({
    session,
    agent: z.string().min(1).optional(),
    // A thread: only the entries of that discussion; exclusive with agent.
    thread: z.number().int().positive().optional(),
    // The chunk size: 50 when omitted, at most 1000.
    limit: z.number().int().positive().optional(),
    // Entry ids: the entries just before it, or every one after it (up to 1000).
    before: z.string().min(1).optional(),
    after: z.string().min(1).optional(),
  })
  .refine((params) => params.before === undefined || params.after === undefined, {
    message: 'before and after are exclusive',
    path: ['after'],
  })
  .refine((params) => params.agent === undefined || params.thread === undefined, {
    message: 'agent and thread are exclusive',
    path: ['thread'],
  });
// A job of several steps or with an orchestrator, as its line shows it: worded by the server.
export const JobBlockSchema = z.object({
  // The folded line.
  head: z.string(),
  // What happened, by step, oldest first.
  groups: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      lines: z.array(z.object({ id: z.string(), text: z.string(), at: z.string() })),
    }),
  ),
  // Says how many lines before those of `groups` are left out.
  earlier: z.string().optional(),
  // What the job gave back once finished.
  summary: z.string().optional(),
});
export type JobBlock = z.infer<typeof JobBlockSchema>;

// What happened to the agents of one job, as one line of the main's chat. An agent without a job
// has its own.
export const JobLineSchema = z.object({
  // `job-<number>`, `agent-<name>` without a job.
  id: z.string(),
  job: z.number().int().positive().nullable(),
  title: z.string().nullable(),
  text: z.string(),
  // When its job was opened, else its first event's: the line's place.
  at: z.string(),
  // It only says what an action line already says: nothing to show.
  quiet: z.literal(true).optional(),
  block: JobBlockSchema.optional(),
  // Oldest first. `received`: what the session read about one; `pending`: it goes to the session
  // with the next message. Most events have neither: they are never sent.
  events: z.array(
    z.object({
      id: z.string(),
      agent: z.string().min(1),
      text: z.string(),
      at: z.string(),
      received: z.object({ at: z.string(), text: z.string() }).optional(),
      pending: z.literal(true).optional(),
    }),
  ),
});
export type JobLine = z.infer<typeof JobLineSchema>;

// A gesture on one or several agents, as its own line of a thread.
export const ActionLineSchema = z.object({
  // `act-<id>`: the place of the line in `messages` carries the same.
  id: z.string(),
  at: z.string(),
  // Who did what, such as `Session started` or `You could not resume`.
  text: z.string(),
  // What the human typed to ask for it, shown as their message above the line.
  message: z.string().optional(),
  // `known`: an agent of that name exists, closed or not, so it can be opened.
  agents: z.array(z.object({ name: z.string().min(1), known: z.boolean() })),
  by: z.enum(['session', 'orchestrator', 'user', 'rucher']).optional(),
  // Why it failed, or what still holds it back.
  reason: z.string().optional(),
  failed: z.literal(true).optional(),
  // The orchestrator that made it: the line is in its thread too.
  lead: z.string().optional(),
  // The tool calls it stands for, which a client leaves out of its list.
  calls: z.array(z.string()),
});
export type ActionLine = z.infer<typeof ActionLineSchema>;

export const ChatHistoryResultSchema = z.object({
  messages: z.array(ChatMessageSchema),
  // Entries of the whole conversation before the first one returned, and in all.
  start: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  // What waits for the model to read it, oldest first: only without a cursor.
  queued: z.array(QueuedMessageSchema).optional(),
  // The cursor was not found: the answer is the newest chunk.
  restarted: z.literal(true).optional(),
  // The main's only: every job line of the session as it stands, in the page or not.
  jobs: z.array(JobLineSchema).optional(),
  // Every action line of the session for the main, an orchestrator's own for its thread.
  actions: z.array(ActionLineSchema).optional(),
  // The number the conversation's next image takes.
  nextImage: z.number().int().positive().optional(),
});

export const ChatCompactParamsSchema = z.object({
  session,
  target: ChatTargetSchema,
  focus: z.string().min(1).optional(),
});
export const ChatCompactResultSchema = z.object({ compacted: z.boolean() });

export const ChatCommandsParamsSchema = z.object({
  session,
  // One conversation: the main's or an agent's.
  target: z.discriminatedUnion('to', [
    z.object({ to: z.literal('main') }),
    z.object({ to: z.literal('agent'), name: z.string().min(1) }),
  ]),
});
export type ChatCommandsParams = z.infer<typeof ChatCommandsParamsSchema>;
// The harness's own commands and skills; empty while none is known.
export const ChatCommandsResultSchema = z.object({
  commands: z.array(
    z.object({
      name: z.string().min(1),
      description: z.string(),
      args: z.string().optional(),
      aliases: z.array(z.string()).optional(),
    }),
  ),
});

export const PermissionResolveParamsSchema = z.object({
  id: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  reason: z.string().optional(),
  // AskUserQuestion's answers, by question index: the label picked or the free text, and for a
  // multi-select the labels picked.
  answers: z
    .record(z.string().regex(/^\d+$/), z.union([z.string(), z.array(z.string())]))
    .optional(),
  scope: PermissionScopeSchema.optional(),
});
// False when another client answered first.
export const PermissionResolveResultSchema = z.object({ resolved: z.boolean() });

export const PendingListParamsSchema = z.object({ session });
export const PendingListResultSchema = z.object({
  items: z.array(PendingItemSchema),
  // Absent on an older server.
  entries: z.array(PendingEntrySchema).optional(),
  // What can still be answered on agents that ask nothing.
  aside: z.array(PendingItemSchema).optional(),
});

export const PendingReplyParamsSchema = z.object({
  session,
  item: z.string().min(1),
  // A PendingOption's id.
  option: z.string().min(1).optional(),
  text: z.string().optional(),
  // What the option asks for, by field.
  fields: z.record(z.string(), z.string()).optional(),
  answers: PermissionResolveParamsSchema.shape.answers,
});
export const PendingReplyResultSchema = z.object({
  line: ReplyLineSchema.nullable(),
  // The item after this one in the list.
  next: z.string().nullable(),
  // The discussion thread the reply opened.
  thread: z.number().int().positive().optional(),
});

const planVersion = z.number().int().nonnegative();
const planAuthor = z.enum(['agent', 'supervisor', 'session']);

export const PlanShowParamsSchema = z.object({
  session,
  agent: z.string().min(1),
  // An older version; absent: the latest.
  version: planVersion.optional(),
});
export const PlanShowResultSchema = z.object({
  version: planVersion,
  author: planAuthor,
  content: z.string(),
  frozen: z.boolean(),
  versions: z.array(z.object({ n: planVersion, author: planAuthor, at: z.string() })),
  // The `steps` block of this content, none started; `problems` instead when one is refused.
  steps: z.array(JobStepViewSchema).optional(),
  problems: z.array(StepProblemSchema).optional(),
  // What could not be checked or will be set aside: blocks nothing.
  warnings: z.array(StepProblemSchema).optional(),
  // With `problems`: what can still be shown of the refused block.
  draft: z.array(JobStepViewSchema).optional(),
  // With `problems`: the written steps `draft` does not hold.
  undrawn: z.array(UndrawnStepSchema).optional(),
  // A step's run can be changed with `plan.setStep`, unless `refused` says why not.
  stepEdit: z.object({ refused: z.string().optional() }).optional(),
  // While a version waits beside the approved steps: what it changes.
  amendment: z.string().optional(),
});

export const PlanSaveParamsSchema = z.object({
  session,
  agent: z.string().min(1),
  content: z.string(),
  // The version the content was edited from.
  base: planVersion,
});
export const PlanSaveResultSchema = z.object({
  version: planVersion,
  // Of the saved content, as in `plan.show`.
  problems: z.array(StepProblemSchema).optional(),
  warnings: z.array(StepProblemSchema).optional(),
});

const planRunField = z.enum(['harness', 'model', 'effort']);
const planStepField = z.enum([...planRunField.options, 'load']);
// Null: the step names nothing.
const planRunValue = z.string().min(1).nullable();

export const PlanStepChoicesParamsSchema = z.object({
  session,
  agent: z.string().min(1),
  step: z.string().min(1),
});
export const PlanStepChoicesResultSchema = z.object({
  fields: z.array(
    z.object({
      field: planRunField,
      label: z.string(),
      // What the step writes.
      value: planRunValue,
      choices: z.array(
        z.object({
          value: planRunValue,
          label: z.string(),
          // Why the step cannot write it.
          unavailable: z.string().optional(),
        }),
      ),
    }),
  ),
  // The load the step has now, its kind's or preset's included.
  load: z
    .object({
      label: z.string(),
      value: z.string().nullable(),
      choices: z.array(z.object({ value: z.string(), label: z.string(), explanation: z.string() })),
    })
    .optional(),
});

export const PlanSetStepParamsSchema = z.object({
  session,
  agent: z.string().min(1),
  // The version the step was read from.
  base: planVersion,
  step: z.string().min(1),
  field: planStepField,
  value: planRunValue,
});

export const ConfigShowParamsSchema = z.object({ workspace: z.string().min(1).optional() });

export const QueueReorderParamsSchema = z.object({
  session,
  agents: z.array(z.string().min(1)).min(1),
});
export const QueueReorderResultSchema = z.object({
  agents: z.array(z.string()),
});

// Events carry the session they belong to; chat events also the runner's message ids.
const fromSession = { session };
// Events of a runner: an absent agent means the session's main.
const fromRunner = { session, agent: z.string().min(1).optional() };
// The chat of an agent in a thread carries its id; absent, the entry is not part of a thread.
const fromChat = { ...fromRunner, thread: z.number().int().positive().optional() };

export const ChangesEventSchema = z.object({ changes: z.array(ChangeSchema) });
export const SessionChangedEventSchema = z.object({ ...fromSession, change: ChangeSchema });
export const TurnChangedEventSchema = z.object({
  ...fromRunner,
  turn: z.enum(['working', 'waiting', 'failed']).nullable(),
});
export const JournalAppendedEventSchema = z.object({ ...fromSession, change: ChangeSchema });

export const ChatDeltaEventSchema = z.object({
  ...fromChat,
  messageId: z.string(),
  text: z.string(),
});
// A human's message comes when the model reads it: its place among the events is its place in the
// conversation.
export const ChatTextMessageEventSchema = z.object({
  ...fromChat,
  messageId: z.string(),
  role: z.enum(['assistant', 'user']),
  text: z.string(),
  // A line the server sent into the conversation, not words typed or answered.
  kind: z.literal('event').optional(),
  images: z.number().int().positive().optional(),
  firstImage: z.number().int().positive().optional(),
  // A message read in mid-turn may be told after what follows it: the `messageId` or tool call `id`
  // it goes ahead of.
  before: z.string().optional(),
});
// Sent again with the same `messageId` on an edit or a state change.
export const ChatQueuedEventSchema = z.object({ ...fromChat, ...QueuedMessageSchema.shape });
// The message never reaches the model: taken back, refused by the runner, or its runner stopped.
export const ChatWithdrawnEventSchema = z.object({
  ...fromChat,
  messageId: z.string(),
  text: z.string(),
  reason: z.enum(['withdrawn', 'failed', 'stopped']),
});
// A compaction starts or ends, whether or not a turn runs. A finished one is told by a
// `chat.message` of kind `event`, under the id its entry has in `chat.history`.
export const ChatCompactingEventSchema = z.object({ ...fromRunner, active: z.boolean() });
// The next message the harness proposes to the session; `null` withdraws it.
export const PromptSuggestionEventSchema = z.object({ session, text: z.string().nullable() });
export const ChatMessageEventSchema = ChatTextMessageEventSchema;
export type ChatTextMessageEvent = z.infer<typeof ChatTextMessageEventSchema>;
export const ChatReasoningEventSchema = z.object({
  ...fromChat,
  messageId: z.string(),
  text: z.string(),
  durationMs: z.number().int().nonnegative().optional(),
});
export const PROGRESS = ['thinking', 'writing', 'call'] as const;
// What the model has begun to write; `null` once that ends. `category` comes with a `call`.
export const ChatProgressEventSchema = z.object({
  ...fromChat,
  doing: z.enum(PROGRESS).nullable(),
  category: ToolCategorySchema.optional(),
});
export type ChatProgressEvent = z.infer<typeof ChatProgressEventSchema>;
export const ChatToolEventSchema = z.object({
  ...fromChat,
  ...ToolCallSchema.omit({ error: true }).shape,
});
export const UsageEventSchema = z.object({
  ...fromRunner,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  firstContextTokens: z.number().int().nonnegative().optional(),
  lastContextTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
});
export const ContextEventSchema = z.object({ ...fromRunner, ...ContextGaugeSchema.shape });
export const PermissionRequestedEventSchema = z.object({
  ...fromRunner,
  id: z.string(),
  tool: z.string(),
  ...ToolFields,
  toolCallId: z.string(),
  question: PermissionQuestionSchema.optional(),
  reason: z.string().optional(),
  cause: PermissionCauseSchema.optional(),
  sessionGrants: SessionGrantsSchema.optional(),
});
export const PermissionResolvedEventSchema = z.object({
  ...fromRunner,
  id: z.string(),
  decision: z.enum(['allow', 'deny']),
  scope: PermissionScopeSchema.optional(),
  // A rule's decision, so a client marks it as automatic.
  by: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('client') }),
      z.object({ kind: z.literal('rule'), rule: z.string().min(1) }),
    ])
    .optional(),
});

// Sent only when the list differs.
export const PendingChangedEventSchema = z.object({
  ...fromSession,
  items: z.array(PendingItemSchema),
  entries: z.array(PendingEntrySchema).optional(),
  aside: z.array(PendingItemSchema).optional(),
});
// A new or updated line, under the same `id`.
export const ReplyChangedEventSchema = z.object({ ...fromSession, line: ReplyLineSchema });
// A new or changed job line, whole, under the same `id`.
export const JobChangedEventSchema = z.object({ ...fromSession, line: JobLineSchema });
// Every action line of the session as it stands: lines group and split as they come.
export const ActionsChangedEventSchema = z.object({
  ...fromSession,
  lines: z.array(ActionLineSchema),
});
// What the session read, as it read it.
export const LineReceivedEventSchema = z.object({
  ...fromSession,
  lines: z.array(z.object({ id: z.string(), text: z.string(), at: z.string() })),
});

export const ATTENTION_REASONS = ['waiting', 'recalled', 'permission', 'question'] as const;
export const AttentionReasonSchema = z.enum(ATTENTION_REASONS);
export type AttentionReason = z.infer<typeof AttentionReasonSchema>;

// The server decides the supervisor must be told: an item entered Waiting on the user, or a
// permission or a question is held. Clients notify from it and do not diff the state themselves.
export const AttentionEventSchema = z.object({
  ...fromRunner,
  reason: AttentionReasonSchema,
  title: z.string(),
  body: z.string(),
});

export const HarnessIdSchema = z.enum(HARNESS_IDS);
