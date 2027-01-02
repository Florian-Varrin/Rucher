import {
  type ApplyBlock,
  ApplyBlockSchema,
  type ApplyCause,
  type ApplyEntry,
  type ApplyFlag,
  ApplyFlagSchema,
  type ApplyOperation,
  type ApplyRepo,
  type ApplyState,
  RucherError,
} from '@rucher/protocol';
import * as z from 'zod/v4';
import { fromJsonColumn, type ProviderData, providerData, toJsonColumn } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';

const files = z.array(z.string());
const touched = z.union([files, z.object({ files, unwritten: files })]);
// What was written, and what was left out.
const LEFT_OUT: readonly ApplyState[] = ['applied', 'committed', 'unapplied'];
const blocks = z.array(ApplyBlockSchema);
const flags = z.array(ApplyFlagSchema);

const WAITING = "('queued', 'applying', 'blocked', 'sent-back')";
const blockedBy = (apply: string, cause: ApplyCause) =>
  `(${apply}.state = 'blocked' AND EXISTS (
     SELECT 1 FROM json_each(${apply}.blocked) WHERE json_extract(value, '$.cause') = '${cause}'))`;
// A closed agent's waiting apply will never go, unless it is being written or its changes are
// already in the repo.
const waits = (apply: string, agent: string) =>
  `(${apply}.state IN ${WAITING} AND (${agent}.status != 'closed' OR ${apply}.state = 'applying'
     OR ${blockedBy(apply, 'check')}))`;
const LIVE = `(a.state = 'applied' OR ${waits('a', 'g')})`;

// The states each state is reached from.
const FROM: Record<ApplyState, readonly ApplyState[]> = {
  queued: ['applying', 'blocked', 'sent-back'],
  applying: ['queued', 'blocked'],
  blocked: ['applying'],
  'sent-back': ['blocked'],
  applied: ['applying', 'blocked'],
  committed: ['applied'],
  unapplied: ['applied'],
  cancelled: ['queued', 'blocked', 'sent-back'],
};

export interface ApplyLockHolder {
  processId: number;
  start: string;
}

export interface ApplyLock {
  repo: string;
  operation: ApplyOperation;
  applyId: number | null;
  takenAt: string;
  // Set before the repo is written to: a lock left with it may stand on a half-written repo.
  writingAt: string | null;
  // What the provider restores from; Carnet never reads inside.
  providerData: ProviderData | null;
  // Kept with no operation left to free it.
  left?: true;
}

interface ApplyRow {
  id: number;
  request: number;
  session: string;
  agent: string;
  state: ApplyState;
  flags: string | null;
  blocked: string | null;
}

interface LockRow {
  repo: string;
  operation: ApplyOperation;
  apply_id: number | null;
  taken_at: string;
  writing_at: string | null;
  provider_data: string | null;
}

const ENTRY = `SELECT a.id, a.request, g.session, g.name AS agent, a.state, a.flags, a.blocked
  FROM applies a JOIN agents g ON g.id = a.agent_id`;

function toEntry(ctx: Ctx, row: ApplyRow): ApplyEntry {
  const repos = ctx.db
    .prepare('SELECT repo, files FROM apply_repos WHERE apply_id = ? ORDER BY repo')
    .all(row.id) as { repo: string; files: string | null }[];
  const blocked = row.state === 'blocked' ? fromJsonColumn(blocks, row.blocked) : null;
  const kept = fromJsonColumn(flags, row.flags);
  return {
    id: Number(row.id),
    request: Number(row.request),
    session: row.session,
    agent: row.agent,
    state: row.state,
    repos: repos.map(({ repo, files: kept }) => {
      const found = fromJsonColumn(touched, kept) ?? [];
      if (Array.isArray(found)) return { repo, files: found };
      const { unwritten } = found;
      return { repo, files: found.files, ...(LEFT_OUT.includes(row.state) ? { unwritten } : {}) };
    }),
    ...(row.state === 'queued' ? waitsFor(ctx, row) : {}),
    ...(kept ? { flags: kept } : {}),
    ...(blocked ? { blocked } : {}),
  };
}

// The agent whose apply a queued one waits behind: earlier in its request, or a failed check.
function holder(
  ctx: Ctx,
  row: Pick<ApplyRow, 'id' | 'request'>,
): { id: number; name: string } | undefined {
  const found = ctx.db
    .prepare(
      `SELECT g.id, g.name FROM applies ahead JOIN agents g ON g.id = ahead.agent_id
       WHERE ahead.id != ? AND (
         (ahead.request = ? AND ahead.id < ? AND ${waits('ahead', 'g')})
         OR (${blockedBy('ahead', 'check')} AND EXISTS (
           SELECT 1 FROM apply_repos held JOIN apply_repos mine ON mine.repo = held.repo
           WHERE held.apply_id = ahead.id AND mine.apply_id = ?)))
       ORDER BY ${blockedBy('ahead', 'check')} DESC, ahead.id LIMIT 1`,
    )
    .get(row.id, row.request, row.id, row.id) as { id: number; name: string } | undefined;
  return found && { id: Number(found.id), name: found.name };
}

function waitsFor(ctx: Ctx, row: ApplyRow): { waitsFor?: string } {
  const found = holder(ctx, row);
  return found ? { waitsFor: found.name } : {};
}

/** The agent a queued apply waits behind, which may be another session's. */
export function applyAhead(ctx: Ctx, id: number): number | undefined {
  const row = ctx.db.prepare('SELECT id, request FROM applies WHERE id = ?').get(id);
  return row ? holder(ctx, row as unknown as ApplyRow)?.id : undefined;
}

export function getApply(ctx: Ctx, id: number): ApplyEntry | undefined {
  const row = ctx.db.prepare(`${ENTRY} WHERE a.id = ?`).get(id) as ApplyRow | undefined;
  return row && toEntry(ctx, row);
}

export function applyAgentId(ctx: Ctx, id: number): number | undefined {
  const row = ctx.db.prepare('SELECT agent_id FROM applies WHERE id = ?').get(id) as
    | { agent_id: number }
    | undefined;
  return row && Number(row.agent_id);
}

/** Every apply of the agents of a job, in the order they reached the repos. */
export function jobApplies(ctx: Ctx, session: string, job: number): ApplyEntry[] {
  const rows = ctx.db
    .prepare(
      `${ENTRY} WHERE g.session = ? AND g.job = ?
       ORDER BY a.stack_order IS NULL, a.stack_order, a.id`,
    )
    .all(session, job) as unknown as ApplyRow[];
  return rows.map((row) => toEntry(ctx, row));
}

/** The jobs where a closed agent's work was committed or taken back. */
export function settledApplyJobs(ctx: Ctx): { session: string; job: number }[] {
  const rows = ctx.db
    .prepare(
      `SELECT DISTINCT g.session, g.job FROM applies a JOIN agents g ON g.id = a.agent_id
       WHERE g.status = 'closed' AND g.job IS NOT NULL AND a.state IN ('committed', 'unapplied')`,
    )
    .all() as unknown as { session: string; job: number }[];
  return rows.map(({ session, job }) => ({ session, job: Number(job) }));
}

/** An agent's applies, oldest first. */
export function agentApplies(ctx: Ctx, agentId: number): ApplyEntry[] {
  const rows = ctx.db
    .prepare(`${ENTRY} WHERE a.agent_id = ? ORDER BY a.id`)
    .all(agentId) as unknown as ApplyRow[];
  return rows.map((row) => toEntry(ctx, row));
}

export function lastApplyMove(ctx: Ctx, agentId: number): string | null {
  const { at } = ctx.db
    .prepare('SELECT MAX(updated_at) AS at FROM applies WHERE agent_id = ?')
    .get(agentId) as { at: string | null };
  return at;
}

function insertRepos(ctx: Ctx, applyId: number, repos: readonly string[]): void {
  const insert = ctx.db.prepare('INSERT INTO apply_repos (apply_id, repo) VALUES (?, ?)');
  for (const repo of new Set(repos)) insert.run(applyId, repo);
}

/** Queues all of them as one request, in the order given, or none. */
export function enqueueApplies(
  ctx: Ctx,
  agents: readonly { agentId: number; repos: readonly string[] }[],
): ApplyEntry[] {
  return transaction(ctx, () => {
    const { request } = ctx.db
      .prepare('SELECT COALESCE(MAX(request), 0) + 1 AS request FROM applies')
      .get() as { request: number };
    return agents.map(({ agentId, repos }) => {
      const waiting = ctx.db
        .prepare(`SELECT 1 FROM applies WHERE agent_id = ? AND state IN ${WAITING}`)
        .get(agentId);
      if (waiting) {
        throw new RucherError('APPLY_PENDING', `An apply of agent ${agentId} is already waiting`);
      }
      const at = nowIso(ctx);
      const id = Number(
        ctx.db
          .prepare(
            "INSERT INTO applies (agent_id, request, state, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?)",
          )
          .run(agentId, request, at, at).lastInsertRowid,
      );
      insertRepos(ctx, id, repos);
      return getApply(ctx, id)!;
    });
  });
}

// A failed check leaves its changes in the repo: nothing else is applied there until the choice.
function heldByCheck(ctx: Ctx, repo: string, applyId: number | undefined): boolean {
  const held = ctx.db
    .prepare(
      `SELECT 1 FROM apply_repos r JOIN applies c ON c.id = r.apply_id
       WHERE r.repo = ? AND c.id IS NOT ? AND ${blockedBy('c', 'check')}`,
    )
    .get(repo, applyId ?? null);
  return held !== undefined;
}

/**
 * The oldest queued apply that can go: its agent has handed it in, its repos are free of a lock and
 * of a failed check, and nothing before it in its request still waits.
 */
export function nextApply(ctx: Ctx, skip?: ReadonlySet<number>): ApplyEntry | undefined {
  const rows = ctx.db
    .prepare(
      `${ENTRY} WHERE a.state = 'queued' AND g.status = 'apply' AND g.pending_status IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM apply_repos mine JOIN apply_locks l ON l.repo = mine.repo
           WHERE mine.apply_id = a.id)
         AND NOT EXISTS (
           SELECT 1 FROM applies ahead JOIN agents owner ON owner.id = ahead.agent_id
           WHERE ahead.request = a.request AND ahead.id < a.id AND ${waits('ahead', 'owner')})
       ORDER BY a.id`,
    )
    .all() as unknown as ApplyRow[];
  return rows
    .map((row) => toEntry(ctx, row))
    .find(
      (entry) =>
        !skip?.has(entry.id) && !entry.repos.some(({ repo }) => heldByCheck(ctx, repo, entry.id)),
    );
}

/** The open agents started to resolve another's apply. */
export function applyResolvers(ctx: Ctx): { session: string; applyId: number }[] {
  const rows = ctx.db
    .prepare(
      `SELECT session, json_extract(provider_data, '$.resolves') AS applyId FROM agents
       WHERE status != 'closed' AND json_extract(provider_data, '$.resolves') IS NOT NULL`,
    )
    .all() as unknown as { session: string; applyId: number }[];
  return rows.map(({ session, applyId }) => ({ session, applyId: Number(applyId) }));
}

/** Every apply sent back to its agent, with when it was. */
export function sentBackApplies(ctx: Ctx): { id: number; at: string }[] {
  const rows = ctx.db
    .prepare("SELECT id, updated_at AS at FROM applies WHERE state = 'sent-back' ORDER BY id")
    .all() as unknown as { id: number; at: string }[];
  return rows.map(({ id, at }) => ({ id: Number(id), at }));
}

/** Every blocked apply, with when it blocked. */
export function blockedApplies(ctx: Ctx): { id: number; at: string }[] {
  const rows = ctx.db
    .prepare("SELECT id, updated_at AS at FROM applies WHERE state = 'blocked' ORDER BY id")
    .all() as unknown as { id: number; at: string }[];
  return rows.map(({ id, at }) => ({ id: Number(id), at }));
}

// What the repo refused is neither written nor the agent's to fix.
const NOT_AFTER_REFUSAL: readonly ApplyState[] = ['applying', 'applied', 'sent-back'];

function setState(ctx: Ctx, id: number, to: ApplyState): void {
  const refusal = blockedBy('applies', 'target');
  let refused = NOT_AFTER_REFUSAL.includes(to) ? `AND NOT ${refusal}` : '';
  // A failed check's changes are still in the repo: queued again, it would let others on top.
  if (to === 'queued') refused = `AND (state != 'blocked' OR ${refusal})`;
  const moved = ctx.db
    .prepare(
      `UPDATE applies SET state = ?, updated_at = ?
       WHERE id = ? AND state IN (${FROM[to].map(() => '?').join(', ')}) ${refused}`,
    )
    .run(to, nowIso(ctx), id, ...FROM[to]);
  if (!Number(moved.changes)) {
    throw new RucherError('APPLY_STATE', `Apply ${id} cannot become ${to} from where it is`);
  }
}

/**
 * Locks every repo or none; false when one is taken, or for an `apply` held by another's failed
 * check. An `apply` lock puts its entry in `applying`.
 */
export function takeApplyLock(
  ctx: Ctx,
  input: {
    repos: readonly string[];
    operation: ApplyOperation;
    applyId?: number | undefined;
    // A process that writes nothing to restore: its lock goes once it is dead.
    holder?: ApplyLockHolder | undefined;
  },
): boolean {
  return transaction(ctx, () => {
    const taken = ctx.db.prepare('SELECT 1 FROM apply_locks WHERE repo = ?');
    if (input.repos.some((repo) => taken.get(repo))) return false;
    const held = (repo: string) => heldByCheck(ctx, repo, input.applyId);
    if (input.operation === 'apply' && input.repos.some(held)) return false;
    if (input.operation === 'apply' && input.applyId !== undefined) {
      setState(ctx, input.applyId, 'applying');
    }
    const insert = ctx.db.prepare(
      'INSERT INTO apply_locks (repo, operation, apply_id, taken_at, provider_data) VALUES (?, ?, ?, ?, ?)',
    );
    const kept = input.holder
      ? toJsonColumn(providerData, { holder: input.holder }, 'provider_data')
      : null;
    for (const repo of new Set(input.repos)) {
      insert.run(repo, input.operation, input.applyId ?? null, nowIso(ctx), kept);
    }
    return true;
  });
}

export function releaseDeadApplyLocks(ctx: Ctx, alive: (holder: ApplyLockHolder) => boolean): void {
  const dead = applyLocks(ctx).filter((lock) => {
    const holder = lock.providerData?.holder as ApplyLockHolder | undefined;
    return holder && !alive(holder);
  });
  if (!dead.length) return;
  releaseApplyLocks(
    ctx,
    dead.map((lock) => lock.repo),
  );
}

/** To record before the repo is written to. */
export function markApplyWriting(ctx: Ctx, repo: string, restore: ProviderData): void {
  const marked = ctx.db
    .prepare('UPDATE apply_locks SET writing_at = ?, provider_data = ? WHERE repo = ?')
    .run(nowIso(ctx), toJsonColumn(providerData, restore, 'provider_data'), repo);
  if (!Number(marked.changes)) {
    throw new RucherError('APPLY_STATE', `No lock on ${repo} to write under`);
  }
}

export function releaseApplyLocks(ctx: Ctx, repos: readonly string[]): void {
  const release = ctx.db.prepare('DELETE FROM apply_locks WHERE repo = ?');
  transaction(ctx, () => {
    for (const repo of repos) release.run(repo);
  });
}

/** Marks the locks of these repos that are kept with no operation left to free them. */
export function leaveApplyLocks(ctx: Ctx, repos: readonly string[]): void {
  const leave = ctx.db.prepare(
    `UPDATE apply_locks SET provider_data = json_set(COALESCE(provider_data, '{}'), '$.left', 1)
     WHERE repo = ?`,
  );
  transaction(ctx, () => {
    for (const repo of repos) leave.run(repo);
  });
}

export function applyLocks(ctx: Ctx): ApplyLock[] {
  const rows = ctx.db
    .prepare('SELECT * FROM apply_locks ORDER BY repo')
    .all() as unknown as LockRow[];
  return rows.map((row) => ({
    repo: row.repo,
    operation: row.operation,
    applyId: row.apply_id === null ? null : Number(row.apply_id),
    takenAt: row.taken_at,
    writingAt: row.writing_at,
    ...lockData(row),
  }));
}

function lockData(row: LockRow): Pick<ApplyLock, 'providerData' | 'left'> {
  const { left, ...data } = fromJsonColumn(providerData, row.provider_data) ?? {};
  return {
    providerData: Object.keys(data).length ? data : null,
    ...(left ? { left: true } : {}),
  };
}

/** What the provider found out about one repo of an apply; an absent field keeps what was there. */
export function recordApplyRepo(
  ctx: Ctx,
  id: number,
  repo: string,
  found: {
    files?: readonly string[] | undefined;
    unwritten?: readonly string[] | undefined;
    providerData?: ProviderData | undefined;
  },
): void {
  const list = found.files as string[] | undefined;
  const unwritten = found.unwritten as string[] | undefined;
  const kept = list && unwritten?.length ? { files: list, unwritten } : list;
  const recorded = ctx.db
    .prepare(
      `UPDATE apply_repos SET files = COALESCE(?, files), provider_data = COALESCE(?, provider_data)
       WHERE apply_id = ? AND repo = ?`,
    )
    .run(
      toJsonColumn(touched, kept, 'files'),
      toJsonColumn(providerData, found.providerData, 'provider_data'),
      id,
      repo,
    );
  if (!Number(recorded.changes)) {
    throw new RucherError('APPLY_STATE', `Apply ${id} does not touch ${repo}`);
  }
}

export function applyProviderData(ctx: Ctx, id: number, repo: string): ProviderData | undefined {
  const row = ctx.db
    .prepare('SELECT provider_data FROM apply_repos WHERE apply_id = ? AND repo = ?')
    .get(id, repo) as { provider_data: string | null } | undefined;
  return fromJsonColumn(providerData, row?.provider_data ?? null) ?? undefined;
}

/**
 * Moves an apply on and frees the locks it holds. `blocked` comes with that state; `flags` add to
 * those kept, and are dropped by a move that leaves nothing written. Going back to `queued` keeps
 * its place; from `sent-back`, or from `blocked` with `repos`, it is a new attempt.
 */
export function moveApply(
  ctx: Ctx,
  id: number,
  to: Exclude<ApplyState, 'applying'>,
  details: {
    blocked?: readonly ApplyBlock[] | undefined;
    flags?: readonly ApplyFlag[] | undefined;
    repos?: readonly string[] | undefined;
  } = {},
): ApplyEntry {
  return transaction(ctx, () => {
    const before = getApply(ctx, id);
    setState(ctx, id, to);
    const again =
      to === 'queued' &&
      (before?.state === 'sent-back' || (before?.state === 'blocked' && !!details.repos));
    if (again) {
      const repos = details.repos ?? before.repos.map(({ repo }) => repo);
      ctx.db.prepare('DELETE FROM apply_repos WHERE apply_id = ?').run(id);
      insertRepos(ctx, id, repos);
    } else if (details.repos) {
      throw new RucherError(
        'APPLY_STATE',
        `Apply ${id} only takes new repos from sent-back or blocked`,
      );
    }
    const nothingWritten = to === 'queued' || to === 'sent-back' || to === 'cancelled';
    const kept = nothingWritten
      ? []
      : [...new Set([...(before?.flags ?? []), ...(details.flags ?? [])])];
    ctx.db
      .prepare(
        `UPDATE applies SET blocked = ?, flags = ?,
           stack_order = CASE WHEN ? = 'applied'
             THEN (SELECT COALESCE(MAX(stack_order), 0) + 1 FROM applies) ELSE stack_order END
         WHERE id = ?`,
      )
      .run(
        to === 'blocked' ? toJsonColumn(blocks, details.blocked as ApplyBlock[], 'blocked') : null,
        kept.length ? toJsonColumn(flags, kept, 'flags') : null,
        to,
        id,
      );
    ctx.db.prepare('DELETE FROM apply_locks WHERE apply_id = ?').run(id);
    return getApply(ctx, id)!;
  });
}

/** Records what a revert left and frees its locks: a crash finds both done, or neither. */
export function settleRevert(
  ctx: Ctx,
  id: number,
  repos: readonly { repo: string; providerData: ProviderData }[],
): void {
  transaction(ctx, () => {
    for (const { repo, providerData } of repos) recordApplyRepo(ctx, id, repo, { providerData });
    releaseApplyLocks(
      ctx,
      repos.map(({ repo }) => repo),
    );
  });
}

/** Queue, stack and lock of one repo, with every session's entries; empty once nothing is left. */
export function applyRepo(ctx: Ctx, repo: string): ApplyRepo {
  const rows = ctx.db
    .prepare(
      `${ENTRY} JOIN apply_repos r ON r.apply_id = a.id
       WHERE r.repo = ? AND ${LIVE} ORDER BY a.stack_order, a.id`,
    )
    .all(repo) as unknown as ApplyRow[];
  const entries = rows.map((row) => toEntry(ctx, row));
  const lock = applyLocks(ctx).find((taken) => taken.repo === repo);
  return {
    repo,
    lock: lock
      ? {
          operation: lock.operation,
          writing: lock.writingAt !== null,
          since: lock.takenAt,
          ...(lock.applyId === null ? {} : { apply: lock.applyId }),
        }
      : null,
    queue: entries.filter((entry) => entry.state !== 'applied').sort((a, b) => a.id - b.id),
    stack: entries.filter((entry) => entry.state === 'applied'),
  };
}

/** Each repo this workspace has an apply in. */
export function applyStatus(ctx: Ctx): ApplyRepo[] {
  const repos = ctx.db
    .prepare(
      `SELECT DISTINCT r.repo FROM apply_repos r
       JOIN applies a ON a.id = r.apply_id
       JOIN agents g ON g.id = a.agent_id
       JOIN sessions s ON s.id = g.session
       WHERE s.workspace = ? AND ${LIVE}
       ORDER BY r.repo`,
    )
    .all(ctx.workspace) as { repo: string }[];
  return repos.map(({ repo }) => applyRepo(ctx, repo));
}
