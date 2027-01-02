import { SpecLaunchSchema } from './spec-index.ts';
import { LaunchSourcesSchema, PresetSnapshotSchema, RunSourcesSchema } from './preset.ts';
import * as z from 'zod/v4';
import {
  AgentModeSchema,
  ChainStepSchema,
  DeliverableSchema,
  DeliverInputSchema,
  DestinationInputSchema,
  ThenSchema,
  STEP_VIAS,
} from './kinds.ts';
import { LevelDescriptionSchema, LevelSchema } from './level.ts';
import { HARNESS_IDS } from './run.ts';
import { HarnessChoiceSchema, HarnessModelSchema } from './state.ts';
import { EffortSchema } from './server.ts';
import { AttachmentInputSchema } from './attachments.ts';
import { launchBriefShape } from './step.ts';
import {
  AgentViewSchema,
  LaunchProposalFieldsSchema,
  LaunchProposalViewSchema,
  LaunchRequestSchema,
} from './state.ts';

// The schemas of the agent, questions and findings methods. An agent is named by its name, as in
// the MCP tools; a method returns data, its tool the text render builds from the same gather.

export const AGENT_STATUSES = [
  'running',
  'discussing',
  'answer',
  'review',
  'apply',
  'test',
  'blocked',
  'closed',
] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const USER_ACTION_STATUSES = [
  'discussing',
  'answer',
  'review',
  'apply',
  'test',
  'blocked',
] as const;
export type UserActionStatus = (typeof USER_ACTION_STATUSES)[number];

export const OPEN_AGENT_STATUSES = ['running', ...USER_ACTION_STATUSES] as const;

export const FINDING_SEVERITIES = ['blocking', 'to_fix', 'suggestion'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_DECISIONS = [
  'fix',
  'sent',
  'fixed',
  'ignored',
  'spawned',
  // Kept by the reviewer itself, fixed once it is promoted.
  'promoted',
  'deferred',
] as const;
export type FindingDecision = (typeof FINDING_DECISIONS)[number];

// The decision or answer that opens a discussion instead of settling the item.
export const DISCUSS = 'discuss';
// The answer that puts a question off, leaving it open.
export const LATER = 'later';

// Words that still read as a built-in kind, beside each kind's name and abbr.
export const KIND_ALIASES = [
  'impl',
  'implementation',
  'planning',
  'analyze',
  'analysis',
  'an',
] as const;

const count = z.number().int().nonnegative();
const itemNumber = z.number().int().min(1);
const agentId = z.number().int().positive();
const session = z.string().min(1);
const agent = z.string().min(1);

export const ProducedSchema = z.array(DeliverableSchema).min(1);
export type Produced = z.infer<typeof ProducedSchema>;

export const RecommendedThenSchema = z.object({ then: ThenSchema, reason: z.string().min(1) });
export type RecommendedThen = z.infer<typeof RecommendedThenSchema>;

// One choice offered for a question: answer is what is recorded, null for a free answer.
export const QuestionOptionSchema = z.object({
  label: z.string(),
  answer: z.string().nullable(),
  recommended: z.boolean(),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

export const QuestionSchema = z.object({
  n: itemNumber,
  total: count,
  text: z.string(),
  context: z.string().nullable(),
  recommendation: z.string(),
  alternatives: z.array(z.string()),
  answer: z.string().nullable(),
  answeredAt: z.string().nullable(),
  // The relayed ones are the user's, as the session or the orchestrator recorded them. Null when who
  // answered is not known.
  answeredBy: z
    .enum(['human', 'relayed', 'relayed-orchestrator', 'session', 'orchestrator'])
    .nullish(),
  // The recommendation, the alternatives, then Later.
  options: z.array(QuestionOptionSchema),
});
export type QuestionData = z.infer<typeof QuestionSchema>;

// One way to route a finding, with the decision that records it. A route that starts a new agent
// carries its kind.
export const FindingRouteOptionSchema = z.object({
  route: z.string(),
  // What a client shows for the route, when the route's own word is not for the human.
  label: z.string().optional(),
  decision: z.enum(FINDING_DECISIONS),
  kind: z.string().optional(),
});
export type FindingRouteOption = z.infer<typeof FindingRouteOptionSchema>;

export const FindingSchema = z.object({
  n: itemNumber,
  total: count,
  severity: z.enum(FINDING_SEVERITIES),
  location: z.string().nullable(),
  text: z.string(),
  fix: z.string().nullable(),
  decision: z.enum(FINDING_DECISIONS).nullable(),
  reason: z.string().nullable(),
  // The reviewer's proposed route.
  route: z.string().nullable(),
  spawnName: z.string().nullable(),
  spawnKind: z.string().nullable(),
  spawnedAgent: agentId.nullable(),
  deliveredAt: z.string().nullable(),
  // Deferred since the last round ended: not asked again before the next one.
  deferredThisRound: z.boolean(),
  // Its place among those still to decide, from 1; null when it is not asked now.
  order: itemNumber.nullable(),
  // The route offered first and the others it can take, while the finding is open.
  recommendedRoute: z.string().nullable(),
  routeOptions: z.array(FindingRouteOptionSchema),
});
export type FindingData = z.infer<typeof FindingSchema>;

// An agent's place in its job's chain.
export const RunStepSchema = z.object({
  run: z.object({
    // The job's number.
    id: z.number().int().positive(),
    name: z.string(),
    status: z.string(),
    steps: z.array(z.object({ kind: z.string(), via: z.enum(STEP_VIAS).optional() })),
  }),
  index: count,
  // The agent holds the chain's step and the chain waits on its gesture.
  current: z.boolean(),
  transition: z.string().optional(),
  taken: z.string().optional(),
  loop: z
    .object({ back: z.string(), rounds: count, used: count, exhausted: z.string().optional() })
    .optional(),
  // The agent a loop sent work back to: once it finishes, this reviewer is resumed.
  backTo: z.string().optional(),
});
export type RunStepData = z.infer<typeof RunStepSchema>;

const lines = z.array(z.string());

export const NEXT_TYPES = [
  'answer',
  'triage',
  'resume',
  'apply',
  'commit',
  'inject',
  'summarize',
  'promote',
  'spawn',
  'send-back',
  'back',
  'close',
  'later',
  'later-after',
] as const;
export type NextType = (typeof NEXT_TYPES)[number];

// One next action of a waiting agent, picked back with agent.next.
export const NextOptionSchema = z.object({
  type: z.enum(NEXT_TYPES),
  label: z.string(),
  recommended: z.boolean(),
  // promote, spawn: the kind it continues as or starts.
  kind: z.string().optional(),
  // send-back: the agent the work goes back to; back: the agent the loop resumes.
  target: z.string().optional(),
  // later-after: the running agent the item waits on.
  after: z.string().optional(),
  // send-back, back: the round of the loop this gesture is, out of its rounds.
  round: z.object({ used: count, rounds: count }).optional(),
  // What the supervisor confirms before it starts.
  confirm: z.string().optional(),
  // promote from a plan: where its job delivers as offered, handed back with the option.
  destination: z.string().optional(),
});
export type NextOptionData = z.infer<typeof NextOptionSchema>;

// The facts of a report preview: excerpts of the sections each contract requires, and state.
export const ReportSummarySchema = z.object({
  agent: AgentViewSchema,
  reportPath: z.string(),
  step: RunStepSchema.optional(),
  report: z.object({ forMain: lines, gaps: lines }).optional(),
  // Steps empty: the agent answered a question in Understanding, kept whole.
  plan: z
    .object({
      understanding: lines,
      steps: lines,
      first: z.string().optional(),
      // For a client only: the plan as answered, whole, in markdown.
      document: z.string().optional(),
    })
    .optional(),
  questions: z.object({ open: count, total: count }).optional(),
  findings: z
    .object({
      verdict: lines,
      pending: z.object({ blocking: count, to_fix: count, suggestion: count }),
      toRoute: count,
      deferred: count,
      notVerified: lines,
    })
    .optional(),
  changes: z
    .object({
      done: lines,
      deviations: lines,
      risks: lines,
      commitMessage: lines,
      // Why Apply is not offered: the agent changed nothing.
      nothingToApply: z.string().optional(),
    })
    .optional(),
  recommendedThen: RecommendedThenSchema.optional(),
  // The then steps its next action offers, the one it leads with first.
  then: z.array(z.string()).optional(),
  // What the supervisor can do next on it, the recommended one first.
  options: z.array(NextOptionSchema),
  // The report's opening, when it holds none of the contract sections.
  excerpt: lines.optional(),
  // For a client only: what the agent handed in, whole, in markdown (a plan as answered).
  document: z.string().optional(),
  // Why its environment stopped it, and what it tried.
  blocked: lines.optional(),
  next: z.string().optional(),
});
export type ReportSummaryData = z.infer<typeof ReportSummarySchema>;

// Fields an agent launch and a promotion share.
const launchFields = {
  mode: AgentModeSchema.optional(),
  target: z.string().optional(),
  baseCommit: z.string().optional(),
  // false: no isolated space, for a kind that would get one.
  isolated: z.literal(false).optional(),
  mission: z.string().optional(),
  deliver: DeliverInputSchema.optional(),
  // The workspace repo the server makes the isolated space from, by name; needed when it has several.
  repo: z.string().min(1).optional(),
  ...launchBriefShape,
};

// The proposal's fields a launch can take none of, which leaving them out would not say.
export const CLEARABLE_LAUNCH_FIELDS = [
  'target',
  'then',
  'harness',
  'model',
  'effort',
  'mission',
  'attachments',
  'destination',
] as const;

export const AgentCreateParamsSchema = z.object({
  session,
  name: z.string().min(1).optional(),
  task: z.string().min(1).optional(),
  kind: z.string().min(1).optional(),
  // Sets what the launch leaves out; with a mission, name and task may be left out.
  preset: z.string().min(1).optional(),
  harness: z.enum(HARNESS_IDS).optional(),
  model: z.string().min(1).optional(),
  effort: EffortSchema.optional(),
  level: LevelSchema.optional(),
  attachments: z.array(AttachmentInputSchema).optional(),
  // Launches a spec-index agent: name, task and kind may be left out.
  spec: SpecLaunchSchema.optional(),
  // The steps that follow `kind`, fixed now.
  then: z.array(ChainStepSchema).optional(),
  // A job's number, an open one's name, or the name of a new one.
  job: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
  destination: DestinationInputSchema.optional(),
  // The ready launch proposal this launch carries out; it is marked launched.
  proposal: z.number().int().positive().optional(),
  // The proposal's `version` as read; the launch is refused when it has changed since.
  proposalVersion: z.string().optional(),
  // Text the person typed or edited, never one a model wrote: it becomes the words of a job this
  // launch opens. Not read under a proposal.
  typed: z.string().optional(),
  // The whole line as typed in a message field: kept in the conversation.
  message: z.string().optional(),
  // Not taken from the proposal; one also given here wins.
  cleared: z.array(z.enum(CLEARABLE_LAUNCH_FIELDS)).optional(),
  ...launchFields,
});
export const AgentCreateResultSchema = z.object({
  agent: AgentViewSchema,
  mode: AgentModeSchema,
  harness: z.enum(HARNESS_IDS),
  model: z.string().nullable(),
  effort: EffortSchema.nullable(),
  // Why harness, model and effort.
  sources: RunSourcesSchema,
  reportPath: z.string().nullable(),
  step: RunStepSchema.optional(),
  // For a preset launch: where each value came from.
  preset: z.object({ name: z.string(), sources: LaunchSourcesSchema }).optional(),
  warnings: z.array(z.string()).optional(),
});

export const AgentListParamsSchema = z.object({ session, all: z.boolean().optional() });
export const AgentListResultSchema = z.object({ agents: z.array(AgentViewSchema) });

export const AgentContextParamsSchema = z.object({ session, agent });
export const AgentContextResultSchema = z.object({
  name: agent,
  kind: z.string(),
  context: AgentModeSchema.nullable(),
  task: z.string().nullable(),
  mission: z.string().nullable(),
  // The preset as the agent was launched with it.
  preset: PresetSnapshotSchema.optional(),
  attachments: z.array(
    z.object({
      type: z.string(),
      title: z.string(),
      bytes: z.number().int().nonnegative().nullable(),
      missing: z.boolean(),
    }),
  ),
});

// Without an agent, the first one waiting on the human.
export const AgentReportParamsSchema = z.object({ session, agent: agent.optional() });
export const AgentReportResultSchema = z.object({ summary: ReportSummarySchema.nullable() });

export const AgentPromoteParamsSchema = z.object({
  session,
  agent,
  kind: z.string().min(1),
  // The name of a new agent, when one starts: else the old one's with a number.
  newName: z.string().min(1).optional(),
  ...launchFields,
});
export const AgentPromoteResultSchema = z.object({
  agent: AgentViewSchema,
  mode: AgentModeSchema,
  sources: RunSourcesSchema,
  // The agent a new one replaced, closed.
  replaced: agent.optional(),
});

export const AgentInjectParamsSchema = z.object({
  session,
  agent,
  section: z.string().optional(),
  full: z.boolean().optional(),
});
export const AgentInjectResultSchema = z.object({
  // The full report, the plan outline or the section's heading.
  part: z.string(),
  lineCount: count,
  text: z.string(),
});

export const AgentModifyParamsSchema = z.object({ session, agent, text: z.string().min(1) });
export const AgentModifyResultSchema = z.object({ agent: AgentViewSchema });

export const AgentCloseParamsSchema = z.object({ session, agent, reason: z.string().optional() });
export const AgentCloseResultSchema = z.object({
  agent: AgentViewSchema,
  sandboxRemoved: z.boolean(),
});

// Pauses the named agents together: none of them starts on the points the others give back.
export const AgentPauseParamsSchema = z.object({ session, agents: z.array(agent).min(1) });
export const AgentPauseResultSchema = z.object({ paused: z.array(z.string()) });

// Continues agents that nothing runs: the named ones of a session, or else all those down that can
// come back and were not stopped on purpose, of one session or of every one.
export const AgentResumeParamsSchema = z
  .object({
    session: session.optional(),
    agents: z.array(agent).min(1).optional(),
    // Starts nothing: says what resuming all would take.
    preview: z.boolean().optional(),
    // Starts the agents named even without room, but never in an emergency.
    force: z.boolean().optional(),
  })
  .refine((params) => params.agents === undefined || params.session !== undefined, {
    message: 'agents are named within a session',
  })
  .refine((params) => !params.preview || params.agents === undefined, {
    message: 'a preview is of resuming all',
  })
  .refine((params) => !params.force || params.agents !== undefined, {
    message: 'only agents named can be forced',
  });
export const AgentResumeResultSchema = z.object({
  agents: z.array(
    z.object({
      session: z.string(),
      agent: z.string(),
      started: z.boolean(),
      // Why it did not start.
      reason: z.string().optional(),
      // It starts by itself once there is room.
      waiting: z.boolean().optional(),
      // Why forcing it was a risk.
      warning: z.string().optional(),
    }),
  ),
  // Resuming all: the other agents down, counted by why they are left out.
  leftOut: z.array(z.object({ reason: z.string(), count: z.number().int().positive() })).optional(),
});
export type AgentResumeData = z.infer<typeof AgentResumeResultSchema>['agents'][number];

// Puts a waiting agent off: to the end of the queue, or until `after` has handed in or closed.
export const AgentLaterParamsSchema = z.object({
  session,
  agent,
  after: z.string().min(1).optional(),
});
export const AgentLaterResultSchema = z.object({ agent: AgentViewSchema });

// Carries out one of the agent's next options. The supervisor's own words go in `text`: what a
// send-back or a modification says. A promotion may also carry how it starts.
export const AgentNextParamsSchema = z.object({
  session,
  agent,
  option: NextOptionSchema.partial({ label: true, recommended: true }).extend({
    mode: AgentModeSchema.optional(),
    mission: z.string().optional(),
    repo: z.string().min(1).optional(),
  }),
  text: z.string().optional(),
});
export const AgentNextResultSchema = z.object({
  // What was done, as a line.
  done: z.string(),
  // The supervisor goes on in a view: answers, triage, a launch proposal or a promotion's form.
  open: z.enum(['questions', 'triage', 'proposal', 'promote']).optional(),
  proposal: z.number().int().positive().optional(),
});

const discussing = z.array(itemNumber);

export const DISCUSSION_ITEMS = ['finding', 'question'] as const;
export type DiscussionItem = (typeof DISCUSSION_ITEMS)[number];

// What the agent proposes once a thread agrees on an outcome: the supervisor confirms it through
// questions.answer or findings.decide, or puts it off.
export const DiscussionProposalSchema = z.union([
  z.object({ answer: z.string().min(1) }),
  z.object({ decision: z.enum(FINDING_DECISIONS), reason: z.string().min(1).optional() }),
]);
export type DiscussionProposal = z.infer<typeof DiscussionProposalSchema>;

// A thread: the discussion of one finding or question with its agent, by its id.
export const ThreadSchema = z.object({
  id: z.number().int().positive(),
  agent,
  item: z.enum(DISCUSSION_ITEMS),
  n: itemNumber,
  // Of the agent's findings or questions.
  total: itemNumber,
  openedAt: z.string(),
  proposal: DiscussionProposalSchema.nullable(),
});
export type Thread = z.infer<typeof ThreadSchema>;

// Opening an item already under discussion returns its thread.
export const DiscussionOpenParamsSchema = z.object({
  session,
  agent,
  item: z.enum(DISCUSSION_ITEMS),
  n: itemNumber,
});
export const DiscussionOpenResultSchema = z.object({ thread: ThreadSchema });

// The open threads of the session, or of one agent.
export const DiscussionListParamsSchema = z.object({ session, agent: agent.optional() });
export const DiscussionListResultSchema = z.object({ threads: z.array(ThreadSchema) });

export const PlannedAgentSchema = z.object({
  name: z.string(),
  kind: z.string(),
  // The findings it takes.
  n: z.array(z.number().int().positive()),
});

export const DISCUSSION_SETTLEMENTS = ['accept', 'later'] as const;
export type DiscussionSettlement = (typeof DISCUSSION_SETTLEMENTS)[number];

// Settles a thread's item: `accept` records what the agent proposed, `later` puts the item off.
export const DiscussionSettleParamsSchema = z.object({
  session,
  thread: z.number().int().positive(),
  settle: z.enum(DISCUSSION_SETTLEMENTS),
});
export const DiscussionSettleResultSchema = z.object({
  agent: AgentViewSchema,
  // As findings.decide, when the settlement ended a round of findings.
  launched: z.array(z.string()),
  proposals: z.array(z.number().int().positive()),
  planned: z.array(PlannedAgentSchema),
  askedMain: z.boolean(),
});

// Without all, the open ones only.
export const QuestionsListParamsSchema = z.object({ session, agent, all: z.boolean().optional() });
export const QuestionsListResultSchema = z.object({
  questions: z.array(QuestionSchema),
  discussing,
});

export const AnswerInputSchema = z.object({ n: itemNumber, answer: z.string().min(1) });
export const QuestionsAnswerParamsSchema = z.object({
  session,
  agent,
  answers: z.array(AnswerInputSchema).min(1),
});
export const AnswerResultSchema = z.object({
  agent: AgentViewSchema,
  answered: count,
  later: count,
  open: count,
  total: count,
  // Opened by this call.
  discussing,
  // Set once every question is answered: the agent moved there.
  status: z.enum(['apply', 'review']).nullable(),
});
export type AnswerResultData = z.infer<typeof AnswerResultSchema>;

export const FindingsListParamsSchema = z.object({ session, agent, all: z.boolean().optional() });
export const FindingsListResultSchema = z.object({
  findings: z.array(FindingSchema),
  discussing,
  // The routes a finding can take now, in its then's order.
  routes: z.array(z.string()),
  // A chain keeps its own route; the reviewer's other one only shows.
  inRun: z.boolean(),
});
export type FindingsListData = z.infer<typeof FindingsListResultSchema>;

export const DecisionInputSchema = z.object({
  n: itemNumber,
  decision: z.enum([...FINDING_DECISIONS, DISCUSS]),
  reason: z.string().optional(),
  // Spawned only: the planned agent and its kind.
  agent: z.string().min(1).optional(),
  kind: z.string().min(1).optional(),
});
export const FindingsDecideParamsSchema = z.object({
  session,
  agent,
  decisions: z.array(DecisionInputSchema).min(1),
  // Only to correct a mistake: re-decide findings already decided.
  override: z.boolean().optional(),
});
export const DECIDE_OUTCOMES = [
  'pending',
  'looping',
  'promoting',
  'deferred',
  'corrected',
  'closed',
] as const;
export const DecideResultSchema = z.object({
  agent: AgentViewSchema,
  decided: count,
  // Opened by this call.
  discussing,
  findings: z.array(FindingSchema),
  toDecide: count,
  toRoute: count,
  deferred: count,
  // Delivered to the target by this call.
  sent: z.array(itemNumber),
  outcome: z.enum(DECIDE_OUTCOMES),
  // Triaged, and it stays open for its own changes to be applied: told with outcome `deferred`.
  applies: z.boolean().optional(),
  round: z.object({ used: count, rounds: count }).optional(),
  // The closing note, when the reviewer closed.
  note: z.string().optional(),
  step: RunStepSchema.optional(),
  // A server session launches the agents the round routed to: their names, then the launch
  // proposals made for those that need the supervisor's choice.
  launched: z.array(z.string()),
  proposals: z.array(z.number().int().positive()),
  // In a session the server does not run: the agents to ask the main to start, nothing told it.
  planned: z.array(PlannedAgentSchema),
  // Whether this call sent the main the findings to fix in main.
  askedMain: z.boolean(),
});
export type DecideResultData = z.infer<typeof DecideResultSchema>;

// The runner's activity line, which Carnet does not hold: the status comes from `changes`.
export const AgentStatusEventSchema = z.object({
  session,
  agent,
  activity: z.string().nullable(),
  since: z.string(),
});

// Once per end of an agent, for notifications and the main's context.
export const AgentDoneEventSchema = z.object({
  session,
  agent,
  status: z.enum(AGENT_STATUSES),
  produced: z.array(DeliverableSchema),
  recommendedThen: RecommendedThenSchema.optional(),
  blocked: z.object({ cause: z.string() }).optional(),
});

// Lines that reached the main, so a client folds them into its chat.
export const MainContextEventSchema = z.object({
  session,
  lines: z.array(z.string()),
  via: z.enum(['prompt', 'tool-result', 'compaction']),
  at: z.string(),
  // The message they went with, when they went with one.
  messageId: z.string().optional(),
});

// The launch proposal's defaults, resolved as agent.create would, without starting anything.
export const LaunchSuggestParamsSchema = z.object({
  session,
  kind: z.string().min(1).optional(),
  preset: z.string().min(1).optional(),
  then: z.array(ChainStepSchema).optional(),
  // Its next step of this kind is what the launch takes.
  job: z.number().int().positive().optional(),
  mode: AgentModeSchema.optional(),
  harness: z.enum(HARNESS_IDS).optional(),
  model: z.string().min(1).optional(),
  effort: EffortSchema.optional(),
  level: LevelSchema.optional(),
  repo: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  // What the cold mission is pre-filled from.
  task: z.string().min(1).optional(),
  attachments: z.array(AttachmentInputSchema).optional(),
  // The mission as edited: blank on a cold launch is a problem. Left out, it is the suggested one.
  mission: z.string().optional(),
});
export const LaunchSuggestResultSchema = z.object({
  kind: z.string(),
  // The job's chain and the step of it this launch takes.
  chain: z.string().nullable(),
  stepIndex: count.nullable(),
  mode: AgentModeSchema,
  // Null when a fork can be taken; else why not (no main conversation, a harness without fork).
  forkUnavailable: z.string().nullable(),
  harness: z.enum(HARNESS_IDS),
  model: z.string().nullable(),
  effort: EffortSchema.nullable(),
  // Why the model, or the harness when none is named.
  runSource: z.string(),
  // The efforts to offer for the model, under any of its names; empty when none is known.
  modelEfforts: z.array(EffortSchema).optional(),
  // The sent values the harness this would run on does not take.
  unheld: z.array(z.enum(['model', 'effort'])).optional(),
  // Where the effort comes from; null without one.
  effortSource: z.string().nullable().optional(),
  level: LevelSchema.optional(),
  // The levels to choose from, as this computer's config words them.
  levels: z.array(LevelDescriptionSchema).optional(),
  // Why each value, the mode for a preset only; absent when the run cannot be resolved.
  sources: RunSourcesSchema.extend({ mode: z.string().optional() }).optional(),
  // What the human should know of the run, which refuses nothing.
  notes: z.array(z.string()).optional(),
  // The `then` given, as one line; null without one.
  thenLabel: z.string().nullable(),
  // Chains the kind's then offers, to launch as `then`. None for a launch that takes a step of a
  // job, which has its steps.
  chains: z.array(z.object({ label: z.string(), then: z.array(ChainStepSchema) })),
  // The workspace repos this launch's workspace can be made from, by name; empty when it needs none.
  repos: z.array(z.string()),
  mainContext: z.object({ tokens: count, coldAbove: count.nullable() }).nullable(),
  // The main's context is above context.coldAbove: the proposal suggests cold.
  suggestCold: z.boolean(),
  // Cold only: the task, the kind or step, and the attachments joined, for the human to edit.
  mission: z.string().nullable(),
  // A name from the key words of the task, free among the open agents.
  name: z.string().nullable(),
  // The one-line label of the agent, from the first sentence of the task, else of the mission.
  label: z.string().nullable(),
  // What this kind can target: main, and the open isolated agents that are not running; empty when
  // the kind takes no target.
  targets: z.array(z.string()),
  // Every harness the server holds, as this launch may take it; absent on an older server.
  harnesses: z.array(HarnessChoiceSchema).optional(),
  // What the harness the agent would run on offers; empty when it lists none.
  models: z.array(HarnessModelSchema),
  // Why agent.create would refuse these choices as they stand, and unsupported settings.
  problems: z.array(z.string()),
});

// The human asks the main to prepare a launch; the proposal comes back through the snapshot.
export const LaunchRequestParamsSchema = LaunchRequestSchema.extend({ session });
export const LaunchRequestResultSchema = z.object({ proposal: z.number().int().positive() });

// The twin of the main's launch_prepare tool.
export const LaunchPrepareParamsSchema = LaunchProposalFieldsSchema.extend({
  session,
  proposal: z.number().int().positive(),
});
export const LaunchPrepareResultSchema = z.object({ proposal: LaunchProposalViewSchema });

export const LaunchDismissParamsSchema = z.object({
  session,
  proposal: z.number().int().positive(),
});
export const LaunchDismissResultSchema = z.object({ proposal: z.number().int().positive() });

export const ReferenceSchema = z.object({
  id: z.number().int().positive(),
  session,
  // agent: in one agent's brief only.
  scope: z.enum(['session', 'agent']),
  path: z.string(),
  title: z.string().nullable(),
  bytes: count.nullable(),
  missing: z.boolean(),
  addedAt: z.string(),
  removedAt: z.string().nullable(),
});
export type ReferenceData = z.infer<typeof ReferenceSchema>;

// A text file, by absolute path. With an agent, it goes into that open agent's brief only.
export const RefAddParamsSchema = z.object({
  session,
  path: z.string().min(1),
  agent: agent.optional(),
});
// With an agent, also its own documents; with all, the removed ones too.
export const RefListParamsSchema = z.object({
  session,
  agent: agent.optional(),
  all: z.boolean().optional(),
});
export const RefListResultSchema = z.object({ references: z.array(ReferenceSchema) });
// By id, or by path.
export const RefRemoveParamsSchema = z.object({ session, ref: z.string().min(1) });
export const ReferenceResultSchema = z.object({ reference: ReferenceSchema });
