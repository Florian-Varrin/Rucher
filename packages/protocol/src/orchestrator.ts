import * as z from 'zod/v4';
import { JobStepViewSchema, StepProblemSchema } from './step.ts';

export const AGENT_ROLES = ['agent', 'orchestrator'] as const;
export const AgentRoleSchema = z.enum(AGENT_ROLES);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

// What a client of protocol 7 reads where it requires a kind: the views' `kind` and `abbr`.
export const ORCHESTRATOR_KIND = 'orchestrator';
export const ORCHESTRATOR_ABBR = 'orc';

export const JOB_LEADS = ['session', 'orchestrator'] as const;
export const JobLeadSchema = z.enum(JOB_LEADS);
export type JobLead = z.infer<typeof JobLeadSchema>;

export const AUTHORISERS = ['human', 'decider', 'orchestrator', 'main'] as const;
export type Authoriser = (typeof AUTHORISERS)[number];

// The words of the person an orchestrator or a session claims for a gesture are kept as claimed, never checked.
export const AuthorisationSchema = z
  .strictObject({ by: z.enum(AUTHORISERS), words: z.string().min(1).optional() })
  .refine(
    (value) => value.words === undefined || value.by === 'orchestrator' || value.by === 'main',
    {
      message: 'only an orchestrator or a session claims words',
      path: ['words'],
    },
  );
export type Authorisation = z.infer<typeof AuthorisationSchema>;

// Where the words that hand a job over come from: a message of the session, an answer to an item,
// or what the person typed to launch the job's first agent.
export const HANDOVER_SOURCES = ['message', 'reply', 'mission'] as const;
export const HandoverSchema = z.strictObject({
  words: z.string().min(1),
  source: z.enum(HANDOVER_SOURCES),
  // The message's or the item's id.
  ref: z.string().min(1).optional(),
});
export type Handover = z.infer<typeof HandoverSchema>;

export const PASSERS = ['decider', 'orchestrator', 'main'] as const;
export const PassedUpSchema = z.object({
  by: z.enum(PASSERS),
  why: z.string().min(1),
  at: z.string(),
});
export type PassedUp = z.infer<typeof PassedUpSchema>;

// What a permission of the user can cover; none covers another.
export const PERMISSION_ACTS = ['apply', 'commit', 'push'] as const;
export const PermissionActSchema = z.enum(PERMISSION_ACTS);
export type PermissionAct = z.infer<typeof PermissionActSchema>;

export const PermissionViewSchema = z.object({
  id: z.number().int().positive(),
  acts: z.array(PermissionActSchema),
  // What the user typed to give it.
  words: z.string(),
  at: z.string(),
});
export type PermissionView = z.infer<typeof PermissionViewSchema>;

export const PermissionCancelParamsSchema = z.strictObject({
  session: z.string().min(1),
  id: z.number().int().positive(),
});
export type PermissionCancelParams = z.infer<typeof PermissionCancelParamsSchema>;

// What happened in a job, for a client's thread; the session's model never reads it.
export const JobEventSchema = z.object({
  session: z.string().min(1),
  id: z.string().min(1),
  job: z.number().int().positive(),
  step: z.string().optional(),
  agent: z.string().optional(),
  // One line, written by the server.
  text: z.string().min(1),
  at: z.string(),
});
export type JobEvent = z.infer<typeof JobEventSchema>;

// The session opens a job from its own steps, in the step format of a plan and under the same check.
export const JobStartParamsSchema = z.strictObject({
  session: z.string().min(1),
  title: z.string().trim().min(1),
  // Read as `StepSchema`, refused step by step rather than as a whole.
  steps: z.array(z.unknown()).min(1),
  handover: HandoverSchema.optional(),
});
export type JobStartParams = z.infer<typeof JobStartParamsSchema>;

// Either the job opened, or why none was.
export const JobStartResultSchema = z.union([
  z.object({
    job: z.number().int().positive(),
    title: z.string(),
    lead: JobLeadSchema,
    steps: z.array(JobStepViewSchema),
    warnings: z.array(StepProblemSchema).optional(),
  }),
  z.object({
    problems: z.array(StepProblemSchema).min(1),
    warnings: z.array(StepProblemSchema).optional(),
  }),
]);
export type JobStartResult = z.infer<typeof JobStartResultSchema>;
