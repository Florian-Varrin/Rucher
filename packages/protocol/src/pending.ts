import * as z from 'zod/v4';
import { DestinationViewSchema, ResolvedDeliverSchema } from './kinds.ts';
import { JobLeadSchema, PassedUpSchema, PermissionViewSchema } from './orchestrator.ts';
import { JobStepViewSchema } from './step.ts';

// What waits on the supervisor, the line a reply leaves and the jobs agents belong to, as plain
// data. An item's id is `permission:<id>`, `question:<agentId>:<n>`, `finding:<agentId>:<n>`,
// `agent:<agentId>`, `proposal:<id>`, or `raise:<id>` to raise `machine.points`.
const jobId = z.number().int().positive();

// What the harness's own question tool (AskUserQuestion) asks, as plain data.
export const PermissionQuestionSchema = z.object({
  questions: z.array(
    z.object({
      text: z.string(),
      header: z.string(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
      multiSelect: z.boolean(),
    }),
  ),
});
export type PermissionQuestion = z.infer<typeof PermissionQuestionSchema>;

// What an answer does to its item, to show before the reply. works: it stays while `text` is done.
export const AnswerEffectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('leaves') }),
  z.object({ type: z.literal('stays') }),
  z.object({ type: z.literal('works'), text: z.string() }),
]);
export type AnswerEffect = z.infer<typeof AnswerEffectSchema>;

export const PendingOptionSchema = z.object({
  // Opaque for the client.
  id: z.string().min(1),
  label: z.string(),
  recommended: z.boolean(),
  // edit: the client opens the launch form.
  role: z.enum(['act', 'later', 'discuss', 'close', 'edit']),
  // It costs the session a turn.
  turn: z.boolean(),
  ask: z.array(
    z.object({
      field: z.enum(['text', 'repo', 'mission']),
      label: z.string(),
      value: z.string().optional(),
      choices: z.array(z.string()).optional(),
    }),
  ),
  // What the client shows, and has confirmed, before it sends the choice.
  confirm: z.string().optional(),
  // Shown to say why, never to be sent.
  unavailable: z.boolean().optional(),
  effect: AnswerEffectSchema.optional(),
});
export type PendingOption = z.infer<typeof PendingOptionSchema>;

export const PendingItemSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    'permission',
    'session-question',
    'question',
    'finding',
    'plan',
    'report',
    'apply',
    'commit',
    'blocked',
    'failed',
    'proposal',
  ]),
  author: z.enum(['agent', 'session', 'server']),
  agent: z.string().nullable(),
  job: z.object({ id: jobId, title: z.string() }).nullable(),
  destination: DestinationViewSchema.optional(),
  title: z.string(),
  // What kind of thing it is, in a word or three.
  what: z.string().optional(),
  text: z.string(),
  // A question's context, a finding's location and fix.
  note: z.string().nullable(),
  options: z.array(PendingOptionSchema),
  // What a text does; null: the item takes none.
  freeText: z.string().nullable(),
  freeTextEffect: AnswerEffectSchema.optional(),
  // plan only: the version of the plan it is about, 0 before the first one.
  version: z.number().int().min(0).optional(),
  // session-question only.
  question: PermissionQuestionSchema.optional(),
  // While it is discussed.
  thread: z.object({ id: z.number().int().positive(), proposal: z.string().nullable() }).optional(),
  detail: z
    .union([
      z.object({ type: z.enum(['plan', 'report', 'triage']), agent: z.string() }),
      z.object({ type: z.literal('raw'), text: z.string() }),
    ])
    .nullable(),
  // Set once it was passed up to the human.
  passedUp: PassedUpSchema.optional(),
  // Who is expected to settle it, and why; of a server that decides it.
  expected: z.object({ who: z.enum(['owner', 'human']), why: z.string() }).optional(),
  at: z.string(),
});
export type PendingItem = z.infer<typeof PendingItemSchema>;

// One gesture of the supervisor: an agent's findings share one, as do its questions; any other item
// has its own. What a client lists and counts.
export const PendingEntrySchema = z.object({
  // Stable while items of it are settled.
  id: z.string().min(1),
  // Its items, in the list's order, each still answered by its own id.
  items: z.array(z.string().min(1)).min(1),
  count: z.number().int().positive(),
  // Its blocking findings.
  blocking: z.number().int().min(0),
  // What it holds, in a few words.
  what: z.string().optional(),
});
export type PendingEntry = z.infer<typeof PendingEntrySchema>;

export const ReplyLineSchema = z.object({
  id: z.string().min(1),
  item: z.string().nullable(),
  job: jobId.nullable(),
  at: z.string(),
  to: z.object({ type: z.enum(['agent', 'session', 'server']), name: z.string().nullable() }),
  text: z.string(),
  // The exact text sent.
  sent: z.string().nullable(),
  state: z.enum(['sent', 'done', 'failed', 'passed-on']),
});
export type ReplyLine = z.infer<typeof ReplyLineSchema>;

// What a client shows to declare a job done, its texts included.
export const JobDoneOfferSchema = z.object({
  // What the summary is when the user writes none.
  hint: z.string(),
  // Set when the end commits without asking.
  commits: z.string().optional(),
  // What the client shows while the end is made.
  busy: z.string(),
  // Of what keeps the job from being done and what a commit would take: a refusal's list and
  // question hold while it stays the same.
  stamp: z.string().optional(),
  // An end of the job is being made.
  underWay: z.literal(true).optional(),
});
export type JobDoneOffer = z.infer<typeof JobDoneOfferSchema>;

/** What the `data` of a refused `job.done` holds. */
export interface JobDoneRefusal {
  // As the offer's, when the refusal was made.
  stamp?: string;
  // What keeps the job from being done; `agent` when one point is about one agent.
  missing?: { text: string; agent?: string | undefined }[];
  // `commit` has to be said: none of the choices is a default.
  ask?: { text: string; choices: { commit: boolean; label: string; busy: string }[] };
}

export const JobViewSchema = z.object({
  id: jobId,
  title: z.string(),
  // Always `session`, the only value protocol 7 reads: `lead` says who leads the job.
  owner: z.literal('session'),
  // Absent: the session.
  lead: JobLeadSchema.optional(),
  state: z.enum(['open', 'closed']),
  // Its open agents, by name, the orchestrator first.
  agents: z.array(z.string()),
  // Of a job an orchestrator leads; without `name`, nobody does.
  leader: z
    .object({
      name: z.string().optional(),
      state: z.string(),
      // `job.resume` puts it back to work.
      resume: z.literal(true).optional(),
    })
    .optional(),
  finished: z.array(z.object({ name: z.string(), abbr: z.string() })),
  // Absent on an older server. stop: one of its agents is in a turn.
  // done: the job can be declared done with `job.done`, even if refused with what is missing.
  can: z
    .object({ rename: z.boolean(), stop: z.boolean(), done: JobDoneOfferSchema.optional() })
    .optional(),
  // What the user let it do until it ends.
  permissions: z.array(PermissionViewSchema).optional(),
  // What it gave back once finished.
  summary: z.string().optional(),
  // How far its changes go, and where they land.
  deliver: z.object(ResolvedDeliverSchema.shape).optional(),
  destination: DestinationViewSchema.optional(),
  // In the order written; absent for a job without steps.
  steps: z.array(JobStepViewSchema).optional(),
  // How far a job of several steps is; `plan` is the agent whose approved plan shows them, `graph`
  // says that `job.show` does, without a plan.
  progress: z
    .object({ text: z.string(), plan: z.string().optional(), graph: z.boolean().optional() })
    .optional(),
});
export type JobView = z.infer<typeof JobViewSchema>;
