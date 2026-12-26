import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Step, StepStatus } from '@rucher/protocol';

interface StepRow {
  job: number;
  id: string;
  definition: string;
  status: StepStatus;
  agent_id: number | null;
  // 1 for a step of an approved plan: a user gives it up, never a cascade.
  planned: number;
}

interface AgentRow {
  status: string;
  isolated_space: string | null;
  nothing_to_apply: number;
}

const SETTLED = "('done', 'skipped')";

const definitionOf = (row: StepRow): Step => JSON.parse(row.definition) as Step;

function stepRows(db: DatabaseSync, where: string, ...params: SQLInputValue[]): StepRow[] {
  return db
    .prepare(
      `SELECT job, id, definition, status, agent_id, preset_def IS NOT NULL AS planned
       FROM job_steps WHERE ${where} ORDER BY position`,
    )
    .all(...params) as unknown as StepRow[];
}

function ownSteps(db: DatabaseSync, agentId: number): StepRow[] {
  return stepRows(db, `agent_id = ? AND status NOT IN ${SETTLED}`, agentId);
}

function write(
  db: DatabaseSync,
  step: Pick<StepRow, 'job' | 'id'>,
  status: StepStatus,
  at: string,
  agentId: number | null = null,
): void {
  db.prepare(
    `UPDATE job_steps SET status = ?, agent_id = COALESCE(?, agent_id), updated_at = ?
     WHERE job = ? AND id = ? AND (status != ? OR agent_id IS NOT COALESCE(?, agent_id))`,
  ).run(status, agentId, at, step.job, step.id, status, agentId);
}

const needs = (step: Step, id: string): boolean =>
  step.target === id || step.continue === id || step.loop?.back === id || !!step.deps?.includes(id);

// The steps nobody started that can no longer be: all that need a skipped one, and those that
// would have continued the agent of a finished one.
function skipFollowers(db: DatabaseSync, step: StepRow, skipped: boolean, at: string): void {
  for (const row of stepRows(db, "job = ? AND status = 'pending'", step.job)) {
    const next = definitionOf(row);
    if (skipped ? !needs(next, step.id) : next.continue !== step.id) continue;
    write(db, row, 'skipped', at);
    skipFollowers(db, row, true, at);
  }
}

// A round sent puts the step back to work, though its agent may never take it up.
function closedByItsCommit(db: DatabaseSync, agentId: number): boolean {
  const last = db
    .prepare('SELECT type FROM events WHERE agent_id = ? ORDER BY id DESC LIMIT 1')
    .get(agentId) as { type: string } | undefined;
  return last?.type === 'committed' || last?.type === 'pr';
}

// Unapplied, and not applied again since, by the server or by hand.
function takenBack(db: DatabaseSync, agentId: number): boolean {
  const last = (table: 'applies' | 'events', column: 'state' | 'type') =>
    (
      db
        .prepare(
          `SELECT ${column} AS found FROM ${table} WHERE agent_id = ?
             AND ${column} IN ('applied', 'committed', 'pr', 'unapplied') ORDER BY id DESC LIMIT 1`,
        )
        .get(agentId) as { found: string } | undefined
    )?.found;
  return last('applies', 'state') === 'unapplied' && last('events', 'type') === 'unapplied';
}

/** A closed agent's work was unapplied: the steps of an approved plan it did no longer stand. */
export function unapplySteps(db: DatabaseSync, agentId: number, at: string): void {
  if (!takenBack(db, agentId)) return;
  const stands = db
    .prepare("SELECT 1 FROM applies WHERE agent_id = ? AND state IN ('applied', 'committed')")
    .get(agentId);
  // With some of its work still there, only the step it did last lost any; else all that wrote code.
  const lost = stands
    ? `rowid = (SELECT rowid FROM job_steps WHERE agent_id = ?1
         AND status IN ('applied', 'done')
         ORDER BY status = 'applied' DESC, updated_at DESC, position DESC LIMIT 1)`
    : `json_extract(kind_def, '$.access[0]') = 'isolated'`;
  db.prepare(
    `UPDATE job_steps SET status = 'blocked', updated_at = ?2
     WHERE agent_id = ?1 AND preset_def IS NOT NULL AND status IN ('applied', 'done')
       AND EXISTS (SELECT 1 FROM agents WHERE id = ?1 AND status = 'closed') AND ${lost}`,
  ).run(agentId, at);
}

function closedStatus(
  db: DatabaseSync,
  step: StepRow,
  agentId: number,
  agent: AgentRow,
): StepStatus {
  if (takenBack(db, agentId)) return 'skipped';
  if (step.status === 'applied') return 'applied';
  if (step.status !== 'handed-in') return closedByItsCommit(db, agentId) ? 'done' : 'skipped';
  if (agent.isolated_space === null || agent.nothing_to_apply) return 'done';
  const integrated = db
    .prepare(
      "SELECT 1 FROM events WHERE agent_id = ? AND type IN ('applied', 'committed', 'pr') LIMIT 1",
    )
    .get(agentId);
  // Work handed in and dropped unapplied was thrown away.
  return integrated ? 'done' : 'skipped';
}

function openStatus(status: string, delivered: boolean): StepStatus | undefined {
  if (status === 'running' || status === 'blocked') return 'running';
  if (status === 'test') return 'applied';
  if (status === 'review' || status === 'apply' || delivered) return 'handed-in';
  // A question or a discussion leaves the step where it stood.
  return undefined;
}

/**
 * Writes what an agent's status says of the steps it does. `delivered` when it just handed in,
 * whatever it waits for next.
 */
export function recordSteps(
  db: DatabaseSync,
  agentId: number,
  at: string,
  delivered = false,
): void {
  const steps = ownSteps(db, agentId);
  if (steps.length === 0) return;
  const agent = db
    .prepare('SELECT status, isolated_space, nothing_to_apply FROM agents WHERE id = ?')
    .get(agentId) as unknown as AgentRow;
  for (const step of steps) {
    if (agent.status !== 'closed') {
      const status = openStatus(agent.status, delivered);
      if (status) write(db, step, status, at);
      continue;
    }
    const status = closedStatus(db, step, agentId, agent);
    if (step.planned) write(db, step, status === 'skipped' ? 'blocked' : status, at);
    else {
      write(db, step, status, at);
      skipFollowers(db, step, status === 'skipped', at);
    }
  }
}

/**
 * An agent leaves its step for its new kind's: `to`, itself or the one that replaces it, goes on
 * with the step that continues it. With none, what follows is never started; a step of an approved
 * plan not applied yet stays with it until its new work is.
 */
export function moveSteps(
  db: DatabaseSync,
  from: number,
  to: number,
  kind: string,
  at: string,
): void {
  for (const step of ownSteps(db, from)) {
    const next = stepRows(db, 'job = ?', step.job).find((row) => {
      const { continue: continued, kind: wanted } = definitionOf(row);
      return (
        continued === step.id &&
        wanted === kind &&
        (row.status === 'pending' || row.agent_id === to)
      );
    });
    if (!next && step.planned && step.status !== 'applied') {
      write(db, step, 'running', at, to);
      continue;
    }
    write(db, step, 'done', at);
    if (next) write(db, next, 'running', at, to);
    else if (!step.planned) skipFollowers(db, step, true, at);
  }
}

/** The work of an agent's step goes on with another one, which then does the step. */
export function handSteps(db: DatabaseSync, from: number, to: number, at: string): void {
  for (const step of ownSteps(db, from)) write(db, step, step.status, at, to);
  recordSteps(db, to, at);
}

/** Every step still to be done in the sessions `where`, a constant clause on jobs, is skipped. */
export function skipStepsWhere(
  db: DatabaseSync,
  where: string,
  params: SQLInputValue[],
  at: string,
): void {
  db.prepare(
    `UPDATE job_steps SET status = 'skipped', updated_at = ?
     WHERE status NOT IN ('applied', 'done', 'skipped')
       AND job IN (SELECT id FROM jobs WHERE ${where})`,
  ).run(at, ...params);
}
