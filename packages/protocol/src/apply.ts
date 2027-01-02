import * as z from 'zod/v4';

const session = z.string().min(1);
const agent = z.string().min(1);
const id = z.number().int().positive();

export const APPLY_STATES = [
  'queued',
  'applying',
  'blocked',
  'sent-back',
  'applied',
  'committed',
  'unapplied',
  'cancelled',
] as const;
export const ApplyStateSchema = z.enum(APPLY_STATES);
export type ApplyState = z.infer<typeof ApplyStateSchema>;

export const ApplyOperationSchema = z.enum(['apply', 'unapply', 'commit']);
export type ApplyOperation = z.infer<typeof ApplyOperationSchema>;

// `target`: the repo itself refuses before anything is written.
export const ApplyCauseSchema = z.enum(['conflict', 'check', 'target']);
export type ApplyCause = z.infer<typeof ApplyCauseSchema>;

// What an entry kept despite a problem still carries.
export const ApplyFlagSchema = z.enum(['conflicts', 'check-failed']);
export type ApplyFlag = z.infer<typeof ApplyFlagSchema>;

// A `target` cause takes `retry` or `cancel`; the others take all but `retry`.
export const APPLY_CHOICES = ['send-back', 'apply-anyway', 'retry', 'cancel'] as const;
export const ApplyChoiceSchema = z.enum(APPLY_CHOICES);
export type ApplyChoice = z.infer<typeof ApplyChoiceSchema>;

export const ApplyBlockSchema = z.object({
  repo: z.string().min(1),
  cause: ApplyCauseSchema,
  files: z.array(z.string()),
  // What to show about it, as is.
  lines: z.array(z.string()),
});
export type ApplyBlock = z.infer<typeof ApplyBlockSchema>;

export const ApplyEntrySchema = z.object({
  id,
  // The ordered list of one `apply.enqueue`.
  request: id,
  session,
  agent,
  state: ApplyStateSchema,
  repos: z.array(
    z.object({
      repo: z.string().min(1),
      files: z.array(z.string()),
      // Applied without them: a conflict no marker shows, where the agent's version was left out.
      unwritten: z.array(z.string()).optional(),
    }),
  ),
  // Queued behind this agent's apply.
  waitsFor: z.string().optional(),
  flags: z.array(ApplyFlagSchema).min(1).optional(),
  // One per repo and cause.
  blocked: z.array(ApplyBlockSchema).min(1).optional(),
  // What `apply.resolve` takes now, the default first; given by `apply.status` and `apply.changed`.
  choices: z.array(ApplyChoiceSchema).min(1).optional(),
  // On the stack: whether its session's `apply.commit` of everything takes it. Given as `choices` is.
  commitsAll: z.boolean().optional(),
  // On the stack: what the commit holding it waits for. Given as `choices` is.
  note: z.string().optional(),
  // On the stack: the server cannot commit it, so it takes `apply.commit` with `byHand`.
  byHand: z.boolean().optional(),
  // On the stack: the server commits it with nothing asked of the user; says after what.
  onItsOwn: z.string().optional(),
  // On the stack: whose work it is, as a name is used again.
  owner: id.optional(),
});
export type ApplyEntry = z.infer<typeof ApplyEntrySchema>;

export const ApplyRepoSchema = z.object({
  repo: z.string().min(1),
  // What to show in place of `repo`.
  label: z.string().optional(),
  // Who is writing to the repo; `apply` is absent for a gesture on several entries.
  lock: z
    .object({
      operation: ApplyOperationSchema,
      writing: z.boolean(),
      since: z.string(),
      apply: id.optional(),
    })
    .nullable(),
  // Waiting, oldest first. A blocked or sent back one holds the rest of its request; a failed check
  // holds the whole repo.
  queue: z.array(ApplyEntrySchema),
  // Applied and not committed, oldest first.
  stack: z.array(ApplyEntrySchema),
});
export type ApplyRepo = z.infer<typeof ApplyRepoSchema>;

export const ApplyEnqueueParamsSchema = z.object({
  session,
  // Applied one at a time, in this order.
  agents: z
    .array(agent)
    .min(1)
    .refine((names) => new Set(names).size === names.length, 'each agent once'),
});
export const ApplyEnqueueResultSchema = z.object({ entries: z.array(ApplyEntrySchema) });

export const ApplyStatusParamsSchema = z.object({ session });
export const ApplyStatusResultSchema = z.object({ repos: z.array(ApplyRepoSchema) });

// Without `id`, every entry the agent has on the stack; the answer is the latest.
export const ApplyUnapplyParamsSchema = z.object({ session, agent, id: id.optional() });
export const ApplyUnapplyResultSchema = z.object({ entry: ApplyEntrySchema });

// Without `agents`, every entry of the session's agents; without `message`, the reports' own.
export const ApplyCommitParamsSchema = z.object({
  session,
  agents: z.array(agent).min(1).optional(),
  // Instead of `agents`: the entries of this entry's agent, which a name used again cannot tell.
  id: id.optional(),
  message: z.string().min(1).optional(),
  // The user committed them already: they only leave the stack.
  byHand: z.boolean().optional(),
});
// `kept`: what of the agents was not closed or taken back, and why.
export const ApplyCommitResultSchema = z.object({
  entries: z.array(ApplyEntrySchema),
  kept: z.array(z.string()).optional(),
});

// `feedback` goes to the agent with send-back. Without `id`, the agent's waiting entry; `id` reaches
// the entry of a closed agent whose name is used again.
export const ApplyResolveParamsSchema = z.object({
  session,
  agent,
  id: id.optional(),
  choice: ApplyChoiceSchema,
  feedback: z.string().min(1).optional(),
});
export const ApplyResolveResultSchema = z.object({ entry: ApplyEntrySchema });

// Both go to every client. `session` is the one whose apply or gesture it is; the repo's view covers
// every session sharing the repo, and is empty once nothing is left there.
export const ApplyChangedEventSchema = z.object({ session, repo: ApplyRepoSchema });

export const ApplyBlockedEventSchema = z.object({
  session,
  agent,
  id,
  blocked: z.array(ApplyBlockSchema).min(1),
});
