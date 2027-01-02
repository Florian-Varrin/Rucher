import * as z from 'zod/v4';
import { AttachmentInputSchema } from './attachments.ts';
import { launchBriefShape } from './step.ts';
import { EffortSchema } from './effort.ts';
import { InterfaceSchema, ModeSchema } from './interface.ts';
import {
  AgentModeSchema,
  ChainStepSchema,
  DeliverInputSchema,
  DestinationInputSchema,
} from './kinds.ts';
import {
  PendingEntrySchema,
  JobViewSchema,
  PendingItemSchema,
  PermissionQuestionSchema,
} from './pending.ts';
import { LevelSchema } from './level.ts';
import { AgentRoleSchema, PermissionViewSchema } from './orchestrator.ts';
import { HARNESS_IDS } from './run.ts';

// The structured status view Carnet computes, as plain data: every string a client shows is built
// from it by the client.
const count = z.number().int().nonnegative();

export { type PermissionQuestion, PermissionQuestionSchema } from './pending.ts';

// Why an agent whose work is not finished has nothing running it.
export const AGENT_STOP_KINDS = ['down', 'paused'] as const;
export type AgentStopKind = (typeof AGENT_STOP_KINDS)[number];

export const AGENT_STATES = ['working', 'waiting', ...AGENT_STOP_KINDS] as const;
export type AgentState = (typeof AGENT_STATES)[number];

// What the machine does while a limit is close, in words. `text` is empty when the machine is
// calm and only a warning is left.
export const MachineStateSchema = z.object({
  text: z.string(),
  // A sensor that holds the agents back, and what to do about it.
  warning: z.string().optional(),
});
export type MachineState = z.infer<typeof MachineStateSchema>;

export const TurnSchema = z.enum(['working', 'waiting', 'failed']);

export const TableItemSchema = z.object({
  session: z.string(),
  text: z.string(),
  status: z.string().nullable(),
  updatedAt: z.string(),
});

// An agent's place in its job's chain.
export const AgentRunStepSchema = z.object({
  job: z.number().int().positive(),
  // Zero-based.
  index: count,
  of: count,
  name: z.string(),
});
export type AgentRunStep = z.infer<typeof AgentRunStepSchema>;

export const AgentViewSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  // Absent for an ordinary agent, and on an older server. An orchestrator has no kind: `kind` and
  // `abbr` then hold the words of its role.
  role: AgentRoleSchema.optional(),
  kind: z.string(),
  abbr: z.string(),
  status: z.string(),
  // What it is doing now, whatever its status; absent once closed or its plan approved.
  state: z.enum(AGENT_STATES).optional(),
  // Set while it is down or paused.
  stopped: z.object({ cause: z.string(), since: z.string() }).optional(),
  level: LevelSchema.optional(),
  // Set while it waits for the machine to have room for it.
  waitingForRoom: z.object({ since: z.string() }).optional(),
  // Set while it may be started without room: what to confirm first.
  forceStart: z.object({ question: z.string() }).optional(),
  // Set while a client may pause it, or start it again.
  pause: z.literal(true).optional(),
  resume: z.literal(true).optional(),
  gesture: z.string(),
  action: z.string(),
  detail: z.object({
    questions: count.optional(),
    findings: z.object({ pending: count, blocking: count, deferred: count }).optional(),
  }),
  blockedOn: z.string().nullable(),
  awaiting: z.string().nullable().optional(),
  blocked: z.boolean(),
  blockedCause: z.string().nullable(),
  note: z.string().nullable(),
  pinned: z.boolean(),
  // Put off to the end of the queue, or until an agent has handed in.
  later: z.enum(['plain', 'after', 'recalled']).nullable(),
  // The agent a Later waits on; the item comes back first once it has handed in or closed.
  laterAfter: z.string().nullable(),
  // Back from a Later after an agent: at the head of waiting on the user.
  recalled: z.boolean(),
  // Its plan is approved and nothing else is asked: in none of waiting, blocked and running.
  planApproved: z.boolean().optional(),
  promotedFrom: z.string().nullable(),
  origin: z.string().optional(),
  reportPath: z.string().nullable(),
  sandbox: z.string().nullable(),
  target: z.string().nullable(),
  harness: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  context: z.string().nullable().optional(),
  // Its place in its job's chain.
  step: AgentRunStepSchema.nullable(),
  // What the supervisor does next on it, or what it waits on, as a line.
  actionText: z.string().nullable(),
  // Its harness, context, model and effort, as a short tag.
  runTag: z.string().nullable(),
  // The tag in full words, without the context.
  runLabel: z.string().nullable().optional(),
  // What it does or waits for, in a few words.
  doing: z.string().nullable().optional(),
  job: z.number().int().positive().nullable(),
  // Set while its job's owner is to settle it: it does not wait for the user.
  expected: z.enum(['orchestrator', 'session']).optional(),
  contextTokens: count.nullable(),
  // How often its conversation was compacted, and the same as a line; null at zero.
  compactions: count.optional(),
  compactionsText: z.string().nullable().optional(),
  // Set while a running agent's context is nearly full.
  contextHint: z.string().nullable().optional(),
});

export const AttachableSchema = z.object({
  label: z.string(),
  attachment: AttachmentInputSchema,
});
export type Attachable = z.infer<typeof AttachableSchema>;

// What the main prepares for a launch: the fields of agent.create, but for the proposal id.
export const LaunchProposalFieldsSchema = z.object({
  name: z.string().min(1),
  // The one-line label of the task, shown wherever the agent is listed.
  task: z.string().min(1),
  kind: z.string().min(1).optional(),
  preset: z.string().min(1).optional(),
  then: z.array(ChainStepSchema).optional(),
  job: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
  mode: AgentModeSchema.optional(),
  harness: z.enum(HARNESS_IDS).optional(),
  model: z.string().min(1).optional(),
  // The person named the harness or model.
  person: z.literal(true).optional(),
  effort: EffortSchema.optional(),
  level: LevelSchema.optional(),
  repo: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  // Required when cold.
  mission: z.string().min(1).optional(),
  attachments: z.array(AttachmentInputSchema).optional(),
  deliver: DeliverInputSchema.optional(),
  destination: DestinationInputSchema.optional(),
  ...launchBriefShape,
});
export type LaunchProposalFields = z.infer<typeof LaunchProposalFieldsSchema>;

export const LaunchRequestSchema = z.object({
  instruction: z.string().min(1),
  // The kind the human chose; the main does not re-decide it.
  kind: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  attachments: z.array(AttachmentInputSchema).optional(),
});
export type LaunchRequest = z.infer<typeof LaunchRequestSchema>;

// requested: the main is preparing it; ready: waiting on the human to launch or dismiss.
export const LaunchProposalViewSchema = z.object({
  id: z.number().int().positive(),
  status: z.enum(['requested', 'ready']),
  request: LaunchRequestSchema,
  // The request's instruction as one line, for a client to list it.
  label: z.string(),
  fields: LaunchProposalFieldsSchema.nullable(),
  // The budget in words, when the fields give one.
  budgetText: z.string().optional(),
  // Differs once the fields do; a launch may send it back.
  version: z.string().optional(),
  // Why the server did not launch it itself; for the supervisor to read, never part of the task.
  problem: z.string().nullable(),
  createdAt: z.string(),
});
export type LaunchProposalView = z.infer<typeof LaunchProposalViewSchema>;

export const SessionKindSchema = z.enum(['active', 'temp']);
export const SessionActivitySchema = z.enum(['running', 'waiting', 'idle']);
export type SessionActivity = z.infer<typeof SessionActivitySchema>;
export const SessionAgeSchema = z.enum(['recent', 'past', 'dormant', 'archived']);
export type SessionAge = z.infer<typeof SessionAgeSchema>;

// The process a session is attached to; an interactive holder is the harness process.
export const AttachedToSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('server') }),
    z.object({
      kind: z.literal('interactive'),
      pid: z.number().int().positive(),
      pidStart: z.string(),
      at: z.string(),
    }),
  ])
  .nullable();

// Where a session runs, in a word: in the server, in a terminal, or nowhere (detached).
export const SessionHolderSchema = z.enum(['server', 'terminal', 'none']);
export type SessionHolder = z.infer<typeof SessionHolderSchema>;

// What a client may do with a session, from its mode, its holder and its age.
export const SessionCanSchema = z.object({
  // A server session no process holds.
  resume: z.boolean(),
  // A detached terminal session the server can take over.
  takeOver: z.boolean(),
  // The server holds it and its runners can close.
  close: z.boolean(),
  // A process holds it and can be asked to let go. Absent on an older server.
  detach: z.boolean().optional(),
  // Why no terminal can take over a session the server holds. Absent on an older server.
  detachBlocked: z.string().optional(),
  archive: z.boolean(),
  // An idle recent session becomes past. Absent on an older server.
  done: z.boolean().optional(),
  // Why a recent session cannot be marked done now. Absent on an older server.
  doneBlocked: z.string().optional(),
  // A past session becomes dormant. Absent on an older server.
  hide: z.boolean().optional(),
  // A pinned session never ages. Both absent on an older server.
  pin: z.boolean().optional(),
  unpin: z.boolean().optional(),
  // A message can be sent to its main; a detached server session is reopened by it.
  message: z.boolean(),
  compact: z.boolean(),
  // Absent on an older server.
  rename: z.boolean().optional(),
});
export type SessionCan = z.infer<typeof SessionCanSchema>;

export const SessionViewSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  kind: SessionKindSchema,
  activity: SessionActivitySchema,
  age: SessionAgeSchema,
  archivedAt: z.string().nullable(),
  // Absent on an older server.
  pinned: z.boolean().optional(),
  interface: z.string(),
  // Whether its process runs.
  status: z.enum(['running', 'idle']),
  mode: ModeSchema,
  attachedTo: AttachedToSchema,
  // Absent on an older server.
  holder: SessionHolderSchema.optional(),
  title: z.string(),
  // The main's harness, model and effort, as a short tag.
  runTag: z.string().nullable(),
  runLabel: z.string().nullable().optional(),
  // The context the main last held.
  contextTokens: count.nullable().optional(),
  // How many gestures wait on the user: from a server that lists them, one per entry.
  waitingCount: count,
  // What waits on the supervisor, in order.
  pending: z.array(PendingItemSchema),
  // What can still be answered on agents that ask nothing; neither listed nor counted as waiting.
  aside: z.array(PendingItemSchema).optional(),
  // Absent on an older server.
  entries: z.array(PendingEntrySchema).optional(),
  jobs: z.array(JobViewSchema),
  // Given before a job existed, waiting for the next one.
  permissions: z.array(PermissionViewSchema).optional(),
  can: SessionCanSchema,
  harness: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  turn: TurnSchema.nullable(),
  main: TableItemSchema.nullable(),
  agents: z.array(AgentViewSchema),
  waiting: z.array(AgentViewSchema),
  blocked: z.array(AgentViewSchema),
  running: z.array(AgentViewSchema),
  proposals: z.array(LaunchProposalViewSchema),
  // What the session's agents hand on, to attach to a launch: a plan, a report, the For the main
  // section.
  attachable: z.array(AttachableSchema),
});

export const StatusViewSchema = z.object({
  at: z.string(),
  workspace: z.string().nullable(),
  sessions: z.array(SessionViewSchema),
  kinds: z.array(z.object({ name: z.string(), abbr: z.string() })),
});
export type StatusViewData = z.infer<typeof StatusViewSchema>;

export const SessionSummarySchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  workspace: z.string().nullable(),
  kind: SessionKindSchema,
  activity: SessionActivitySchema,
  age: SessionAgeSchema,
  archivedAt: z.string().nullable(),
  // Absent on an older server.
  pinned: z.boolean().optional(),
  interface: InterfaceSchema,
  mode: ModeSchema,
  harness: z.enum(HARNESS_IDS).nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable().optional(),
  attachedTo: AttachedToSchema,
  // Absent on an older server.
  holder: SessionHolderSchema.optional(),
  lastActiveAt: z.string().optional(),
  title: z.string(),
  runTag: z.string().nullable(),
  runLabel: z.string().nullable().optional(),
  // The context the main last held.
  contextTokens: count.nullable().optional(),
  waitingCount: count,
  can: SessionCanSchema,
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

// Why a tool call reached a person: the mode asks, a rule asks, a question, the classifier's denial
// limit, or the classifier could not check.
export const PermissionCauseSchema = z.enum(['mode', 'rule', 'question', 'denials', 'unchecked']);
export type PermissionCause = z.infer<typeof PermissionCauseSchema>;
export const PermissionScopeSchema = z.enum(['once', 'session']);
export type PermissionScope = z.infer<typeof PermissionScopeSchema>;
// What "for the session" grants, as readable rule text; absent when the harness offers no such choice.
export const SessionGrantsSchema = z.array(z.string());

export const TOOL_CATEGORIES = ['read', 'edit', 'run', 'search', 'other'] as const;
export const ToolCategorySchema = z.enum(TOOL_CATEGORIES);

// What a call did, to be joined into a sentence: `text` and `many` hold only for status `done`.
// A client joins the calls of one `many` into it, `{n}` their number, those of one `key` counting
// once, and a count of 1 reads `text`. `now` words a call running, waiting, refused, failed or cut,
// next to its status.
export const ToolActSchema = z.object({
  text: z.string(),
  many: z.string().optional(),
  key: z.string().optional(),
  now: z.string().optional(),
});
export type ToolAct = z.infer<typeof ToolActSchema>;

// A tool call in words, with the harness's own input.
export const ToolFields = {
  // The call in words, such as "reads `src/a.ts`".
  line: z.string(),
  category: ToolCategorySchema,
  // The file or the pattern it works on, when it has one.
  target: z.string().optional(),
  act: ToolActSchema.optional(),
  // Its argument, short.
  args: z.string().optional(),
  // The harness's own input, whole.
  raw: z.unknown(),
};

// A question the main still waits on, so a client that connects later can answer it.
export const PendingPermissionSchema = z.object({
  id: z.string(),
  tool: z.string(),
  ...ToolFields,
  // The tool call it is about, to match the request to the call in the conversation.
  toolCallId: z.string(),
  question: PermissionQuestionSchema.optional(),
  reason: z.string().optional(),
  cause: PermissionCauseSchema.optional(),
  sessionGrants: SessionGrantsSchema.optional(),
});
export type PendingPermission = z.infer<typeof PendingPermissionSchema>;

// The harness's context gauge, with the server's verdict against the soft threshold.
export const ContextGaugeSchema = z.object({
  tokens: z.number().int().nonnegative(),
  compactAt: z.number().int().positive().optional(),
  window: z.number().int().positive().optional(),
  autoCompact: z.boolean(),
  compactSuggested: z.boolean(),
});
export type ContextGaugeView = z.infer<typeof ContextGaugeSchema>;

export const HarnessModelSchema = z.object({
  id: z.string(),
  label: z.string().optional(),
  default: z.boolean().optional(),
  // Empty: the model takes none. Absent: not known.
  efforts: z.array(EffortSchema).optional(),
});

export const HarnessChoiceSchema = z.object({
  id: z.enum(HARNESS_IDS),
  // Why this choice would be refused; absent when it can be made.
  unavailable: z.string().optional(),
});

export const HarnessCapabilitiesSchema = z.object({
  fork: z.boolean(),
  resume: z.boolean(),
  // What a message can add to a running turn: nothing, text only, or images too.
  steer: z.enum(['none', 'text', 'full']),
  permission: z.enum(['callback', 'hook']),
  // The `StartOpts.permissionMode` values the harness accepts.
  permissionModes: z.array(z.string()),
  // Who creates the worktrees: the harness itself, or Rucher.
  worktree: z.enum(['native', 'rucher']),
  // How a conversation is taken up again.
  recovery: z.array(z.string()),
  multiRoot: z.boolean(),
  writeFence: z.boolean(),
  subagents: z.boolean(),
  images: z.boolean(),
  cost: z.boolean(),
  // Compaction on demand, with an optional focus.
  compact: z.boolean(),
  // A compaction on demand keeps the focus it is given. Absent on an older server.
  compactFocus: z.boolean().optional(),
  // The model's thinking reaches the stream.
  reasoning: z.boolean(),
  // Reports when the model reads each message, and withdraws one it has not read.
  delivery: z.boolean(),
  // Honours `StartOpts.compactAt`.
  setCompactAt: z.boolean(),
  // Proposes the human's next message. Absent on an older server.
  promptSuggestions: z.boolean().optional(),
  // Tells the model by itself that a command left in the background ended.
  tellsCommandEnd: z.boolean().optional(),
});
export type HarnessCapabilities = z.infer<typeof HarnessCapabilitiesSchema>;

// A harness the server runs, with what it can do, whether or not an agent runs on it.
export const HarnessInfoSchema = z.object({
  id: z.enum(HARNESS_IDS),
  capabilities: HarnessCapabilitiesSchema,
  // What its account offers; absent until read, and on an older server.
  models: z.array(HarnessModelSchema).optional(),
  // Why no agent can run on it now; absent when one can.
  unusable: z.string().optional(),
  // Its binary is outside the versions its adapter supports, which blocks nothing.
  warning: z.string().optional(),
});
export type HarnessInfo = z.infer<typeof HarnessInfoSchema>;

export const RunnerInfoSchema = z.object({
  session: z.string(),
  // The agent it runs; null for the session's main. Absent on an older server.
  agent: z.string().nullable().optional(),
  harness: z.enum(HARNESS_IDS),
  activity: z.enum(['working', 'waiting', 'idle']),
  permissions: z.array(PendingPermissionSchema),
  // Unknown until the runner's first turn ends.
  context: ContextGaugeSchema.optional(),
  compact: z.boolean().optional(),
  // The harness takes images in a message. Absent on an older server.
  images: z.boolean().optional(),
  // Its conversation is being compacted now.
  compacting: z.boolean().optional(),
  // The session's queue waits for the supervisor's next message, even once a turn ends.
  held: z.boolean().optional(),
  // The next message the harness proposes, until a newer message or turn starts.
  suggestion: z.string().optional(),
});
export type RunnerInfo = z.infer<typeof RunnerInfoSchema>;

export const ChangeSchema = z.object({
  seq: z.number().int().positive(),
  at: z.string(),
  workspace: z.string().nullable(),
  session: z.string().nullable(),
  entity: z.string(),
  id: z.string(),
  op: z.enum(['insert', 'update', 'delete']),
  payload: z.record(z.string(), z.unknown()).nullable(),
});
export type ChangeData = z.infer<typeof ChangeSchema>;

// origin: `default`, `profile <name>` or `key`, as `rucher config show --sources` prints it.
export const ConfigSourceSchema = z.object({
  level: z.enum(['default', 'global', 'workspace', 'session']),
  origin: z.string(),
});

export const ResolvedConfigSchema = z.object({
  workspace: z.string().nullable(),
  values: z.record(z.string(), z.unknown()),
  sources: z.record(z.string(), ConfigSourceSchema),
  problems: z.array(z.string()),
});
export type ResolvedConfigData = z.infer<typeof ResolvedConfigSchema>;
