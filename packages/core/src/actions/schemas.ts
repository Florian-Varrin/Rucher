import {
  AgentCreateParamsSchema,
  AgentInjectParamsSchema,
  AgentModifyParamsSchema,
  AgentPromoteParamsSchema,
  DecisionInputSchema,
  DeliverableSchema,
  OPEN_AGENT_STATUSES,
  QuestionsAnswerParamsSchema,
  RecommendedThenSchema,
  RucherError,
} from '@rucher/protocol';
import * as z from 'zod/v4';
import { AGENT_STEPS } from './agents.ts';

// Shapes only: the business rules (limits, allowed decisions, routes) stay in the actions, with
// their own error codes. Keys are the protocol's method names; agent.done and agent.step are the
// interactive tools' own.
const worktree = z.union([z.string().min(1), z.literal(false)]).optional();

export const ACTION_SCHEMAS = {
  // A launch from the interactive harness also takes a run, a sandbox, a worktree path and cold
  // or fork flags; one in a server session, the repo its worktree comes from.
  'agent.create': AgentCreateParamsSchema.omit({
    session: true,
    mode: true,
    effort: true,
    worktree: true,
  }).extend({
    workflowRun: z.number().int().min(1).optional(),
    worktree,
    sandbox: z.string().optional(),
    cold: z.boolean().optional(),
    fork: z.boolean().optional(),
    repo: z.string().min(1).optional(),
  }),
  'agent.promote': AgentPromoteParamsSchema.omit({
    session: true,
    agent: true,
    kind: true,
    mode: true,
    worktree: true,
  }).extend({
    kind: z.string().optional(),
    worktree,
    cold: z.boolean().optional(),
    fork: z.boolean().optional(),
    repo: z.string().min(1).optional(),
  }),
  'agent.inject': AgentInjectParamsSchema.omit({ session: true, agent: true }),
  'agent.modify': AgentModifyParamsSchema.omit({ session: true, agent: true }),
  'agent.done': z.object({
    reportPath: z.string().min(1),
    hasQuestions: z.boolean().optional(),
    questions: z
      .array(
        z.object({
          text: z.string(),
          context: z.string().optional(),
          recommendation: z.string(),
          alternatives: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    findings: z
      .array(
        z.object({
          severity: z.string(),
          location: z.string().optional(),
          text: z.string(),
          fix: z.string().optional(),
          route: z.string().optional(),
        }),
      )
      .optional(),
    produced: z.array(DeliverableSchema).optional(),
    recommendedThen: RecommendedThenSchema.optional(),
    blocked: z
      .object({ on: z.literal('environment'), cause: z.string().min(1), tried: z.string().min(1) })
      .optional(),
  }),
  'questions.answer': QuestionsAnswerParamsSchema.shape.answers,
  'agent.step': z.object({
    name: z.string().min(1),
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional(),
    link: z.string().optional(),
    note: z.string().optional(),
    next: z.enum(OPEN_AGENT_STATUSES).optional(),
  }),
  // The decision is checked by the action, with its own code.
  'findings.decide': z.array(DecisionInputSchema.extend({ decision: z.string() })).min(1),
} as const;

export type ActionMethod = keyof typeof ACTION_SCHEMAS;

export function parseAction<Input>(method: ActionMethod, input: Input): Input {
  const result = ACTION_SCHEMAS[method].safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new RucherError(
      'INVALID_INPUT',
      `${method}: ${issue?.message ?? 'invalid input'}${path}`,
    );
  }
  return input;
}
