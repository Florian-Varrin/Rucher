import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from './context.ts';
import { nowIso } from './context.ts';
import { rollbackCount, transaction } from './db/transaction.ts';

export const LOAD_JOURNAL_KEEP_DAYS = 30;
// Within it, readings that change nothing else only move the worst values.
const MOMENT_MS = 60_000;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

export interface LoadReading {
  // The share of all processors in use, 0 to 1.
  cpu?: number | undefined;
  processors: number;
  // Bytes.
  memory: { total: number; available: number };
  // In °C; the critical point is the one the sensor declares.
  sensors: readonly { id: string; name: string; temperature: number; critical?: number }[];
}

/** The highest processor use and temperatures, and the least free memory, of several readings. */
export interface LoadWorst {
  cpu?: number | undefined;
  // Bytes.
  availableMemory: number;
  // In °C, by sensor id.
  temperatures: Record<string, number>;
}

export interface LoadUsage {
  // Processors kept busy, 1 being one.
  cpu?: number | undefined;
  // Bytes.
  memory: number;
}

export interface LoadHolder {
  kind: 'agent' | 'command';
  id: number;
  name: string;
  points: number;
}

/** What the machine and the points are at one time. */
export interface LoadState {
  // Null when the machine could not be read.
  reading: LoadReading | null;
  holders: readonly LoadHolder[];
  total: number;
  ceiling: number;
}

export interface LoadWaitStep extends LoadState {
  at: string;
  reason: string;
  // Until the next step; null when the machine could not be read.
  worst: LoadWorst | null;
}

export type LoadWaitOutcome =
  | 'started'
  // A person started it without room.
  | 'forced'
  | 'dropped'
  // No server was there to see its end.
  | 'lost';

export interface LoadOwner {
  session: string;
  // Both null for a session's own command.
  agent: number | null;
  agentName: string | null;
}

export interface LoadWaitInput extends LoadOwner {
  // The heavy command that waits; null when the agent itself does.
  command: number | null;
  points: number;
}

export interface LoadWait extends LoadWaitInput {
  id: number;
  startedAt: string;
  // Null while it waits.
  endedAt: string | null;
  outcome: LoadWaitOutcome | null;
  // Null while it waits, or when nothing was measured at its end.
  end: LoadState | null;
  steps: LoadWaitStep[];
}

export interface PointsChangeInput {
  // Null for the total.
  agent: { id: number; name: string; session: string } | null;
  from: number;
  to: number;
  cause: string;
  // What the agent used, or the other programs for the total.
  usage: LoadUsage | null;
  reading: LoadReading | null;
}

export interface PointsChange extends PointsChangeInput {
  id: number;
  at: string;
}

export interface HeavyCommandInput extends LoadOwner {
  command: string;
  points: number;
  // Where it was asked from; absent when not said.
  folder?: string | null | undefined;
}

export interface HeavyCommandEnd {
  // Null when it was stopped or its end was not seen.
  exitCode: number | null;
  // Null when it could not be measured.
  usage: HeavyCommandUsage | null;
}

export interface HeavyCommandUsage {
  // Processors kept busy, 1 being one.
  averageCpu: number;
  peakCpu: number;
  // Bytes.
  peakMemory: number;
}

export interface HeavyCommand extends HeavyCommandInput, HeavyCommandEnd {
  id: number;
  folder: string | null;
  // What it ran on; null when that is not certain.
  code: string | null;
  askedAt: string;
  // Null while it waits, or when it ended without running.
  startedAt: string | null;
  endedAt: string | null;
}

export interface LoadPeriod {
  // ISO dates, `until` excluded.
  since?: string | undefined;
  until?: string | undefined;
}

interface WaitRow {
  id: number;
  session: string;
  agent: number | null;
  agent_name: string | null;
  command: number | null;
  points: number;
  started_at: string;
  ended_at: string | null;
  outcome: LoadWaitOutcome | null;
  end_moment: number | null;
}

interface MomentRow {
  id: number;
  at: string;
  reading: string | null;
  worst: string | null;
  holders: string;
  total: number;
  ceiling: number;
}

interface StepRow extends MomentRow {
  step_at: string;
  reason: string;
}

// The moment under way: its worst values are written once it closes.
interface OpenMoment {
  id: number;
  at: number;
  reading: string | null;
  points: string;
  worst: LoadWorst | null;
  // A later reading was added to it.
  added: boolean;
  // The reason of each wait that has a step on it.
  reasons: Map<number, string>;
  rollbacks: number;
}

interface PointsRow {
  id: number;
  at: string;
  session: string | null;
  agent: number | null;
  agent_name: string | null;
  from_points: number;
  to_points: number;
  cause: string;
  usage: string | null;
  reading: string | null;
}

interface CommandRow {
  id: number;
  session: string;
  agent: number | null;
  agent_name: string | null;
  command: string;
  points: number;
  asked_at: string;
  started_at: string | null;
  ended_at: string | null;
  exit_code: number | null;
  average_cpu: number | null;
  peak_cpu: number | null;
  peak_memory: number | null;
  folder: string | null;
  code: string | null;
}

const parsed = <T>(value: string | null): T | null =>
  value === null ? null : (JSON.parse(value) as T);

function readingJson(reading: LoadReading | null): string | null {
  if (!reading) return null;
  const { cpu, processors, memory, sensors } = reading;
  return JSON.stringify({
    cpu,
    processors,
    memory: { total: memory.total, available: memory.available },
    sensors: sensors.map(({ id, name, temperature, critical }) => ({
      id,
      name,
      temperature,
      critical,
    })),
  });
}

function worstOf(worst: LoadWorst | null, reading: LoadReading | null): LoadWorst | null {
  if (!reading) return worst;
  const cpus = [worst?.cpu, reading.cpu].filter((cpu) => cpu !== undefined);
  const temperatures = { ...worst?.temperatures };
  for (const { id, temperature } of reading.sensors) {
    temperatures[id] = Math.max(temperatures[id] ?? -Infinity, temperature);
  }
  return {
    ...(cpus.length > 0 ? { cpu: Math.max(...cpus) } : {}),
    availableMemory: Math.min(worst?.availableMemory ?? Infinity, reading.memory.available),
    temperatures,
  };
}

const stateOf = (row: MomentRow): LoadState => ({
  reading: parsed<LoadReading>(row.reading),
  holders: JSON.parse(row.holders) as LoadHolder[],
  total: row.total,
  ceiling: row.ceiling,
});

function waitOf(ctx: Ctx, row: WaitRow): LoadWait {
  const steps = ctx.db
    .prepare(
      `SELECT load_moments.*, step.at AS step_at, step.reason
       FROM load_wait_steps AS step JOIN load_moments ON load_moments.id = step.moment
       WHERE step.wait = ? ORDER BY step.id`,
    )
    .all(row.id) as unknown as StepRow[];
  const end =
    row.end_moment === null
      ? undefined
      : (ctx.db
          .prepare('SELECT * FROM load_moments WHERE id = ?')
          .get(row.end_moment) as unknown as MomentRow);
  const open = openMoment(ctx);
  return {
    id: row.id,
    session: row.session,
    agent: row.agent,
    agentName: row.agent_name,
    command: row.command,
    points: row.points,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
    end: end ? stateOf(end) : null,
    steps: steps.map((step) => {
      const state = stateOf(step);
      const worst = step.id === open?.id ? open.worst : parsed<LoadWorst>(step.worst);
      return {
        at: step.step_at,
        reason: step.reason,
        ...state,
        worst: worst ?? worstOf(null, state.reading),
      };
    }),
  };
}

function pointsOf(row: PointsRow): PointsChange {
  return {
    id: row.id,
    at: row.at,
    agent:
      row.agent === null ? null : { id: row.agent, name: row.agent_name!, session: row.session! },
    from: row.from_points,
    to: row.to_points,
    cause: row.cause,
    usage: parsed<LoadUsage>(row.usage),
    reading: parsed<LoadReading>(row.reading),
  };
}

function commandOf(row: CommandRow): HeavyCommand {
  return {
    id: row.id,
    session: row.session,
    agent: row.agent,
    agentName: row.agent_name,
    command: row.command,
    points: row.points,
    folder: row.folder,
    code: row.code,
    askedAt: row.asked_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    exitCode: row.exit_code,
    usage:
      row.peak_memory === null
        ? null
        : {
            averageCpu: row.average_cpu!,
            peakCpu: row.peak_cpu!,
            peakMemory: row.peak_memory,
          },
  };
}

const openMoments = new WeakMap<DatabaseSync, OpenMoment>();

// A rollback may have taken back the moment, or steps on it.
function openMoment(ctx: Ctx): OpenMoment | undefined {
  const moment = openMoments.get(ctx.db);
  if (!moment || moment.rollbacks === rollbackCount()) return moment;
  if (!ctx.db.prepare('SELECT 1 FROM load_moments WHERE id = ?').get(moment.id)) {
    openMoments.delete(ctx.db);
    return undefined;
  }
  const steps = ctx.db
    .prepare('SELECT wait, reason FROM load_wait_steps WHERE moment = ?')
    .all(moment.id) as unknown as { wait: number; reason: string }[];
  moment.reasons = new Map(steps.map(({ wait, reason }) => [wait, reason]));
  moment.rollbacks = rollbackCount();
  return moment;
}

function closeMoment(ctx: Ctx): void {
  const moment = openMoment(ctx);
  openMoments.delete(ctx.db);
  if (!moment?.added) return;
  ctx.db
    .prepare('UPDATE load_moments SET worst = ? WHERE id = ?')
    .run(moment.worst && JSON.stringify(moment.worst), moment.id);
}

const holdersJson = (holders: readonly LoadHolder[]) =>
  JSON.stringify(
    holders
      .map(({ kind, id, name, points }) => ({ kind, id, name, points }))
      .toSorted((a, b) => a.kind.localeCompare(b.kind) || a.id - b.id),
  );

const pointsKey = ({ holders, total, ceiling }: LoadState) =>
  `${total}/${ceiling}/${holdersJson(holders)}`;

function stillOpen(ctx: Ctx, moment: OpenMoment, state: LoadState): boolean {
  const age = ctx.now().getTime() - moment.at;
  return age >= 0 && age < MOMENT_MS && moment.points === pointsKey(state);
}

function newMoment(ctx: Ctx, state: LoadState): OpenMoment {
  closeMoment(ctx);
  const reading = readingJson(state.reading);
  const at = nowIso(ctx);
  const { lastInsertRowid } = ctx.db
    .prepare(
      'INSERT INTO load_moments (at, reading, holders, total, ceiling) VALUES (?, ?, ?, ?, ?)',
    )
    .run(at, reading, holdersJson(state.holders), state.total, state.ceiling);
  const moment: OpenMoment = {
    id: Number(lastInsertRowid),
    at: Date.parse(at),
    reading,
    points: pointsKey(state),
    worst: worstOf(null, state.reading),
    added: false,
    reasons: new Map(),
    rollbacks: rollbackCount(),
  };
  openMoments.set(ctx.db, moment);
  return moment;
}

// Shared only while it holds this very reading: its worst values may come from before.
function momentOf(ctx: Ctx, state: LoadState): OpenMoment {
  const open = openMoment(ctx);
  const same =
    open &&
    !open.added &&
    stillOpen(ctx, open, state) &&
    open.reading === readingJson(state.reading);
  return same ? open : newMoment(ctx, state);
}

function addReading(moment: OpenMoment, reading: LoadReading | null): void {
  if (!reading || readingJson(reading) === moment.reading) return;
  moment.worst = worstOf(moment.worst, reading);
  moment.added = true;
}

function addStep(ctx: Ctx, moment: OpenMoment, wait: number, reason: string): void {
  ctx.db
    .prepare('INSERT INTO load_wait_steps (wait, at, moment, reason) VALUES (?, ?, ?, ?)')
    .run(wait, nowIso(ctx), moment.id, reason);
  moment.reasons.set(wait, reason);
}

const isOpen = (ctx: Ctx, id: number) =>
  ctx.db.prepare('SELECT 1 FROM load_waits WHERE id = ? AND ended_at IS NULL').get(id) !==
  undefined;

/** Returns the wait's id: the one already open for the same agent or command, if any. */
export function startLoadWait(
  ctx: Ctx,
  input: LoadWaitInput,
  reason: string,
  state: LoadState,
): number {
  const open = ctx.db
    .prepare(
      `SELECT id FROM load_waits WHERE ended_at IS NULL AND command IS ?1
         AND (?1 IS NOT NULL OR agent = ?2)`,
    )
    .get(input.command, input.agent) as { id: number } | undefined;
  if (open) {
    noteLoadWaits(ctx, state, [{ id: open.id, reason }]);
    return open.id;
  }
  return transaction(ctx, () => {
    const { lastInsertRowid } = ctx.db
      .prepare(
        `INSERT INTO load_waits (session, agent, agent_name, command, points, started_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.session, input.agent, input.agentName, input.command, input.points, nowIso(ctx));
    const id = Number(lastInsertRowid);
    addStep(ctx, momentOf(ctx, state), id, reason);
    return id;
  });
}

/**
 * All that waits at one reading. Writes only when a reason or the points changed, or once a
 * minute: otherwise the worst values move in memory, and a crash loses at most that minute.
 */
export function noteLoadWaits(
  ctx: Ctx,
  state: LoadState,
  waits: readonly { id: number; reason: string }[],
): void {
  const found = openMoment(ctx);
  const current = found && stillOpen(ctx, found, state) ? found : undefined;
  const known = waits.filter(({ id }) => current?.reasons.has(id));
  const others = waits.filter(({ id }) => !current?.reasons.has(id) && isOpen(ctx, id));
  if (known.length + others.length === 0) return;
  if (current && known.every(({ id, reason }) => current.reasons.get(id) === reason)) {
    addReading(current, state.reading);
    if (others.length === 0) return;
    transaction(ctx, () => {
      for (const { id, reason } of others) addStep(ctx, current, id, reason);
    });
    return;
  }
  transaction(ctx, () => {
    const moment = newMoment(ctx, state);
    for (const { id, reason } of [...known, ...others]) addStep(ctx, moment, id, reason);
  });
}

/** `state` is what the machine and the points were when it was let go. */
export function endLoadWait(
  ctx: Ctx,
  id: number,
  outcome: LoadWaitOutcome,
  state?: LoadState,
): void {
  if (!isOpen(ctx, id)) return;
  transaction(ctx, () => {
    const moment = state ? momentOf(ctx, state).id : null;
    ctx.db
      .prepare('UPDATE load_waits SET ended_at = ?, outcome = ?, end_moment = ? WHERE id = ?')
      .run(nowIso(ctx), outcome, moment, id);
    // What is read from now on is not part of this wait.
    if (openMoment(ctx)?.reasons.has(id)) closeMoment(ctx);
  });
}

/** Ends the open waits not in `kept` as lost, dated by the last that is known of them. */
export function loseLoadWaits(ctx: Ctx, kept: readonly number[]): number {
  closeMoment(ctx);
  return Number(
    ctx.db
      .prepare(
        `UPDATE load_waits SET outcome = 'lost', ended_at = COALESCE(
             (SELECT MAX(at) FROM load_wait_steps WHERE wait = load_waits.id), started_at)
         WHERE ended_at IS NULL AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(JSON.stringify(kept)).changes,
  );
}

/** The waits under way at some time of the period, the oldest first. */
export function listLoadWaits(ctx: Ctx, { since, until }: LoadPeriod = {}): LoadWait[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM load_waits
       WHERE (?1 IS NULL OR ended_at IS NULL OR ended_at >= ?1) AND (?2 IS NULL OR started_at < ?2)
       ORDER BY started_at, id`,
    )
    .all(since ?? null, until ?? null) as unknown as WaitRow[];
  return rows.map((row) => waitOf(ctx, row));
}

export function openLoadWaits(ctx: Ctx): LoadWait[] {
  const rows = ctx.db
    .prepare('SELECT * FROM load_waits WHERE ended_at IS NULL ORDER BY started_at, id')
    .all() as unknown as WaitRow[];
  return rows.map((row) => waitOf(ctx, row));
}

export function addPointsChange(ctx: Ctx, change: PointsChangeInput): void {
  if (change.from === change.to) return;
  const { agent, usage } = change;
  ctx.db
    .prepare(
      `INSERT INTO load_points
         (at, session, agent, agent_name, from_points, to_points, cause, usage, reading)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nowIso(ctx),
      agent?.session ?? null,
      agent?.id ?? null,
      agent?.name ?? null,
      change.from,
      change.to,
      change.cause,
      usage && JSON.stringify({ cpu: usage.cpu, memory: usage.memory }),
      readingJson(change.reading),
    );
}

/** Of one agent, of the total alone, or of all when `of` is absent; the oldest first. */
export function listPointsChanges(
  ctx: Ctx,
  { since, until, of }: LoadPeriod & { of?: number | 'total' | undefined } = {},
): PointsChange[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM load_points
       WHERE (?1 IS NULL OR at >= ?1) AND (?2 IS NULL OR at < ?2)
         AND (?3 IS NULL OR agent IS ?4)
       ORDER BY at, id`,
    )
    .all(
      since ?? null,
      until ?? null,
      of === undefined ? null : 1,
      typeof of === 'number' ? of : null,
    ) as unknown as PointsRow[];
  return rows.map(pointsOf);
}

/** The total last noted, while what heat took of it is not all back. */
export function heatedTotal(ctx: Ctx): number | undefined {
  const row = ctx.db
    .prepare(
      `SELECT MAX(from_points) AS before,
         (SELECT to_points FROM load_points WHERE agent IS NULL ORDER BY id DESC LIMIT 1) AS total
       FROM load_points
       WHERE agent IS NULL AND cause = 'heat' AND id > COALESCE(
         (SELECT MAX(id) FROM load_points
          WHERE agent IS NULL AND cause NOT IN ('heat', 'calm')), 0)`,
    )
    .get() as { before: number | null; total: number | null };
  const { before, total } = row;
  return before !== null && total !== null && total < before ? total : undefined;
}

export function askHeavyCommand(ctx: Ctx, input: HeavyCommandInput): number {
  return Number(
    ctx.db
      .prepare(
        `INSERT INTO load_commands (session, agent, agent_name, command, points, folder, asked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.session,
        input.agent,
        input.agentName,
        input.command,
        input.points,
        input.folder ?? null,
        nowIso(ctx),
      ).lastInsertRowid,
  );
}

export function startHeavyCommand(ctx: Ctx, id: number): void {
  ctx.db
    .prepare(
      `UPDATE load_commands SET started_at = ?
       WHERE id = ? AND started_at IS NULL AND ended_at IS NULL`,
    )
    .run(nowIso(ctx), id);
}

export function endHeavyCommand(ctx: Ctx, id: number, { exitCode, usage }: HeavyCommandEnd): void {
  ctx.db
    .prepare(
      `UPDATE load_commands SET ended_at = ?, exit_code = ?, average_cpu = ?, peak_cpu = ?,
         peak_memory = ?
       WHERE id = ? AND ended_at IS NULL`,
    )
    .run(
      nowIso(ctx),
      exitCode,
      usage?.averageCpu ?? null,
      usage?.peakCpu ?? null,
      usage?.peakMemory ?? null,
      id,
    );
}

export function setHeavyCommandCode(ctx: Ctx, id: number, code: string): void {
  ctx.db
    .prepare('UPDATE load_commands SET code = ? WHERE id = ? AND ended_at IS NOT NULL')
    .run(code, id);
}

/** The commands that ended on this code, the oldest end first. */
export function listCommandsOnCode(ctx: Ctx, code: string): HeavyCommand[] {
  const rows = ctx.db
    .prepare('SELECT * FROM load_commands WHERE code = ? ORDER BY ended_at, id')
    .all(code) as unknown as CommandRow[];
  return rows.map(commandOf);
}

/** The commands asked for or running at some time of the period, the oldest first. */
export function listHeavyCommands(ctx: Ctx, { since, until }: LoadPeriod = {}): HeavyCommand[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM load_commands
       WHERE (?1 IS NULL OR ended_at IS NULL OR ended_at >= ?1) AND (?2 IS NULL OR asked_at < ?2)
       ORDER BY asked_at, id`,
    )
    .all(since ?? null, until ?? null) as unknown as CommandRow[];
  return rows.map(commandOf);
}

export function openHeavyCommands(ctx: Ctx): HeavyCommand[] {
  const rows = ctx.db
    .prepare('SELECT * FROM load_commands WHERE ended_at IS NULL ORDER BY asked_at, id')
    .all() as unknown as CommandRow[];
  return rows.map(commandOf);
}

/** What is still open stays, whatever its age. */
export function purgeLoadJournal(ctx: Ctx, olderThanDays = LOAD_JOURNAL_KEEP_DAYS): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MILLISECONDS).toISOString();
  const purged = [
    'DELETE FROM load_waits WHERE ended_at < ?',
    'DELETE FROM load_points WHERE at < ?',
    'DELETE FROM load_spare_waits WHERE at < ?',
    'DELETE FROM load_commands WHERE ended_at < ?',
  ].reduce((sum, sql) => sum + Number(ctx.db.prepare(sql).run(cutoff).changes), 0);
  ctx.db.exec(`
DELETE FROM load_moments
WHERE NOT EXISTS (SELECT 1 FROM load_wait_steps WHERE moment = load_moments.id)
  AND NOT EXISTS (SELECT 1 FROM load_waits WHERE end_moment = load_moments.id)`);
  return purged;
}
