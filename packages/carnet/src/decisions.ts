import { RucherError } from '@rucher/protocol';
import { checkAgentInSession } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';

// Who answered: level 1 is the deterministic rules, the last level the human or the main.
export const DECISION_ACTORS = ['rule', 'decider', 'human', 'supervisor'] as const;
export type DecisionActor = (typeof DECISION_ACTORS)[number];

// shadow: the answer is journaled, not applied.
export const DECISION_MODES = ['off', 'shadow', 'on'] as const;
export type DecisionMode = (typeof DECISION_MODES)[number];

export const DECISION_LEVELS = [1, 2, 3, 4] as const;

export interface Decision {
  id: number;
  session: string;
  agentId: number | null;
  usage: string;
  level: number;
  actor: DecisionActor;
  mode: DecisionMode;
  question: unknown;
  answer: unknown;
  action: string;
  humanAnswer: unknown;
  latencyMs: number | null;
  at: string;
}

export interface RecordDecisionInput {
  agentId?: number | null | undefined;
  usage: string;
  level: number;
  actor: DecisionActor;
  mode?: DecisionMode | undefined;
  question: unknown;
  answer?: unknown;
  action: string;
  humanAnswer?: unknown;
  latencyMs?: number | null | undefined;
}

interface DecisionRow {
  id: number;
  session: string;
  agent_id: number | null;
  usage: string;
  level: number;
  actor: DecisionActor;
  mode: DecisionMode;
  question: string;
  answer: string | null;
  action: string;
  human_answer: string | null;
  latency_ms: number | null;
  at: string;
}

const toJson = (value: unknown): string | null =>
  value === undefined || value === null ? null : JSON.stringify(value);
const fromJson = (text: string | null): unknown => (text === null ? null : JSON.parse(text));

function toDecision(row: DecisionRow): Decision {
  return {
    id: Number(row.id),
    session: row.session,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    usage: row.usage,
    level: Number(row.level),
    actor: row.actor,
    mode: row.mode,
    question: fromJson(row.question),
    answer: fromJson(row.answer),
    action: row.action,
    humanAnswer: fromJson(row.human_answer),
    latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
    at: row.at,
  };
}

function invalid(message: string): never {
  throw new RucherError('INVALID_INPUT', message);
}

export function recordDecision(ctx: Ctx, session: string, input: RecordDecisionInput): Decision {
  if (!input.usage) invalid('A decision needs its usage');
  if (!DECISION_LEVELS.includes(input.level as (typeof DECISION_LEVELS)[number])) {
    invalid(`Unknown decision level ${input.level}`);
  }
  if (!DECISION_ACTORS.includes(input.actor)) invalid(`Unknown decision actor ${input.actor}`);
  const mode = input.mode ?? 'on';
  if (!DECISION_MODES.includes(mode)) invalid(`Unknown decision mode ${mode}`);
  if (!input.action) invalid('A decision needs the action taken');
  if (input.agentId != null) checkAgentInSession(ctx, session, input.agentId);
  const result = ctx.db
    .prepare(
      `INSERT INTO decisions (session, agent_id, usage, level, actor, mode, question, answer,
         action, human_answer, latency_ms, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      input.agentId ?? null,
      input.usage,
      input.level,
      input.actor,
      mode,
      JSON.stringify(input.question ?? null),
      toJson(input.answer),
      input.action,
      toJson(input.humanAnswer),
      input.latencyMs ?? null,
      nowIso(ctx),
    );
  return requireDecision(ctx, Number(result.lastInsertRowid));
}

export function requireDecision(ctx: Ctx, id: number): Decision {
  const row = ctx.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id) as
    | DecisionRow
    | undefined;
  if (!row) invalid(`No decision ${id}`);
  return toDecision(row);
}

// The human came after the decision (shadow mode, or an answer that overrode it).
export function setHumanAnswer(ctx: Ctx, id: number, humanAnswer: unknown): Decision {
  requireDecision(ctx, id);
  ctx.db.prepare('UPDATE decisions SET human_answer = ? WHERE id = ?').run(toJson(humanAnswer), id);
  return requireDecision(ctx, id);
}

export interface ListDecisionsOptions {
  agentId?: number | undefined;
  usage?: string | undefined;
  limit?: number | undefined;
}

// Newest first.
export function listDecisions(
  ctx: Ctx,
  session: string,
  options: ListDecisionsOptions = {},
): Decision[] {
  const conditions = ['session = ?'];
  const values: (string | number)[] = [session];
  if (options.agentId !== undefined) {
    conditions.push('agent_id = ?');
    values.push(options.agentId);
  }
  if (options.usage !== undefined) {
    conditions.push('usage = ?');
    values.push(options.usage);
  }
  const rows = ctx.db
    .prepare(`SELECT * FROM decisions WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...values, options.limit ?? -1) as unknown as DecisionRow[];
  return rows.map(toDecision);
}
