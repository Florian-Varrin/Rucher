import * as z from 'zod/v4';
import { deliverable, recommendedThen } from '../agent-json.ts';
import { CarnetError } from '../errors.ts';
import { OPEN_AGENT_STATUSES } from '../status/model.ts';
import { AGENT_STEPS } from './agents.ts';

// Shapes only: the business rules (limits, allowed decisions, routes) stay in the actions, with
// their own error codes. Keys are the protocol's draft method names, so the schemas can move there.
export const ACTION_SCHEMAS = {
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
    produced: z.array(deliverable).optional(),
    recommendedThen: recommendedThen.optional(),
  }),
  'questions.answer': z.array(z.object({ n: z.number().int(), answer: z.string() })),
  'agent.step': z.object({
    name: z.string().min(1),
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional(),
    note: z.string().optional(),
    next: z.enum(OPEN_AGENT_STATUSES).optional(),
  }),
  'findings.decide': z
    .array(
      z.object({
        n: z.number().int(),
        decision: z.string(),
        reason: z.string().optional(),
        agent: z.string().optional(),
        kind: z.string().optional(),
      }),
    )
    .min(1),
} as const;

export type ActionMethod = keyof typeof ACTION_SCHEMAS;

export function parseAction<Input>(method: ActionMethod, input: Input): Input {
  const result = ACTION_SCHEMAS[method].safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new CarnetError(
      'INVALID_INPUT',
      `${method}: ${issue?.message ?? 'invalid input'}${path}`,
    );
  }
  return input;
}
