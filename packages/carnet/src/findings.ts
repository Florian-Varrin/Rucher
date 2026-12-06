import { agentIdOf, checkAgentName, requireAgentId } from './agents.ts';
import type { KindRegistry } from './kind-registry.ts';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';
import { sanitizeNote } from './status/note.ts';

export const FINDING_SEVERITIES = ['blocking', 'to_fix', 'suggestion'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_DECISIONS = [
  'fix',
  'sent',
  'fixed',
  'ignored',
  'spawned',
  'deferred',
] as const;
export type FindingDecision = (typeof FINDING_DECISIONS)[number];

export const FINDING_ROUTES = ['send back', 'in main', 'implement', 'plan', 'research'] as const;
export type FindingRoute = (typeof FINDING_ROUTES)[number];

export const SPAWN_KINDS = ['implement', 'plan', 'research'] as const;
export type SpawnKind = (typeof SPAWN_KINDS)[number];

// Unapplied work goes back to its author; once applied, a suggestion is small enough for the
// main agent and anything heavier gets its own implement agent. The reviewer's own route wins
// while it is still possible.
export function recommendedRoute(
  severity: FindingSeverity,
  canSendBack: boolean,
  proposed?: FindingRoute | null,
): FindingRoute {
  if (proposed && (proposed !== 'send back' || canSendBack)) return proposed;
  if (canSendBack) return 'send back';
  return severity === 'suggestion' ? 'in main' : 'implement';
}

export interface FindingInput {
  severity: FindingSeverity;
  location?: string | undefined;
  text: string;
  fix?: string | undefined;
  route?: FindingRoute | undefined;
}

export interface Finding {
  n: number;
  total: number;
  severity: FindingSeverity;
  location: string | null;
  text: string;
  fix: string | null;
  decision: FindingDecision | null;
  reason: string | null;
  // The reviewer's proposed route.
  route: FindingRoute | null;
  spawnName: string | null;
  spawnKind: SpawnKind | null;
  spawnedAgent: number | null;
  deliveredAt: string | null;
}

export interface DecisionInput {
  n: number;
  decision: FindingDecision;
  reason?: string | undefined;
  // Spawned only: the planned agent and its kind.
  agent?: string | undefined;
  kind?: SpawnKind | undefined;
}

// open: undecided, chosen to fix or deferred; undecided: no decision yet.
export type FindingFilter = 'all' | 'open' | 'undecided';

interface FindingRow {
  n: number;
  severity: FindingSeverity;
  location: string | null;
  text: string;
  fix: string | null;
  decision: FindingDecision | null;
  reason: string | null;
  route: FindingRoute | null;
  spawn_name: string | null;
  spawn_kind: SpawnKind | null;
  spawned_agent: number | null;
  delivered_at: string | null;
}

export function isFindingDecision(value: unknown): value is FindingDecision {
  return typeof value === 'string' && (FINDING_DECISIONS as readonly string[]).includes(value);
}

export function isFindingRoute(value: unknown): value is FindingRoute {
  return typeof value === 'string' && (FINDING_ROUTES as readonly string[]).includes(value);
}

// A deferred finding is put off, not settled: its review stays open.
export function isOpen(finding: { decision: FindingDecision | null }): boolean {
  return finding.decision === null || finding.decision === 'fix' || finding.decision === 'deferred';
}

const FINDING_COLUMNS =
  'n, severity, location, text, fix, decision, reason, route, spawn_name, spawn_kind, spawned_agent, delivered_at';

// Deferred findings come after the others, so the ones never asked are asked first.
const OPEN_ORDER = (finding: Finding) => (finding.decision === 'deferred' ? 1 : 0);

function toFinding(row: FindingRow, total: number): Finding {
  return {
    n: row.n,
    total,
    severity: row.severity,
    location: row.location,
    text: row.text,
    fix: row.fix,
    decision: row.decision,
    reason: row.reason,
    route: row.route,
    spawnName: row.spawn_name,
    spawnKind: row.spawn_kind,
    spawnedAgent: row.spawned_agent === null ? null : Number(row.spawned_agent),
    deliveredAt: row.delivered_at,
  };
}

export function findingsOf(ctx: Ctx, id: number): Finding[] {
  const rows = ctx.db
    .prepare(`SELECT ${FINDING_COLUMNS} FROM review_findings WHERE agent_id = ? ORDER BY n`)
    .all(id) as unknown as FindingRow[];
  return rows.map((row) => toFinding(row, rows.length));
}

export function listFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  filter: FindingFilter = 'all',
): Finding[] {
  const id = agentIdOf(ctx, session, agent);
  if (id === undefined) return [];
  const all = findingsOf(ctx, id);
  if (filter === 'all') return all;
  if (filter === 'undecided') return all.filter((finding) => finding.decision === null);
  return all
    .filter(isOpen)
    .sort((left, right) => OPEN_ORDER(left) - OPEN_ORDER(right) || left.n - right.n);
}

// Numbered blocking first, so the order findings are handled in is their numbering.
export function replaceFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  inputs: readonly FindingInput[],
): Finding[] {
  const badRoutes = inputs.filter(
    (input) => input.route !== undefined && !isFindingRoute(input.route),
  );
  if (badRoutes.length) {
    throw new CarnetError(
      'INVALID_ROUTE',
      `Unknown route ${badRoutes.map((input) => `"${String(input.route)}"`).join(', ')}: use ${FINDING_ROUTES.join(', ')}`,
    );
  }
  const sorted = [...inputs].sort(
    (a, b) => FINDING_SEVERITIES.indexOf(a.severity) - FINDING_SEVERITIES.indexOf(b.severity),
  );
  const id = requireAgentId(ctx, session, agent);
  ctx.db.prepare('DELETE FROM review_findings WHERE agent_id = ?').run(id);
  const insert = ctx.db.prepare(
    `INSERT INTO review_findings (agent_id, n, severity, location, text, fix, route)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  sorted.forEach((input, index) => {
    insert.run(
      id,
      index + 1,
      input.severity,
      input.location?.trim() || null,
      input.text.trim(),
      input.fix?.trim() || null,
      input.route ?? null,
    );
  });
  return listFindings(ctx, session, agent);
}

export function decideFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  decisions: readonly DecisionInput[],
  override = false,
  kinds?: KindRegistry,
): Finding[] {
  const current = new Map(listFindings(ctx, session, agent).map((finding) => [finding.n, finding]));
  const missing = decisions.filter((item) => !current.has(item.n)).map((item) => item.n);
  if (missing.length) {
    throw new CarnetError(
      'FINDING_NOT_FOUND',
      `No finding ${missing.join(', ')} for ${agent}; review_findings lists them`,
    );
  }
  const unknown = decisions.filter((item) => !isFindingDecision(item.decision));
  if (unknown.length) {
    throw new CarnetError(
      'INVALID_DECISION',
      `Unknown decision ${unknown.map((item) => `"${String(item.decision)}"`).join(', ')}: use ${FINDING_DECISIONS.join(', ')}`,
    );
  }
  const unexplained = decisions.filter(
    (item) => item.decision === 'ignored' && !item.reason?.trim(),
  );
  if (unexplained.length) {
    throw new CarnetError(
      'REASON_REQUIRED',
      `Ignoring finding ${unexplained.map((item) => item.n).join(', ')} needs a short reason`,
    );
  }
  const unplanned = decisions.filter(
    (item) =>
      item.decision === 'spawned' &&
      (!item.agent?.trim() || !(SPAWN_KINDS as readonly string[]).includes(item.kind ?? '')),
  );
  if (unplanned.length) {
    throw new CarnetError(
      'INVALID_DECISION',
      `Spawning finding ${unplanned.map((item) => item.n).join(', ')} needs the planned agent name and its kind (${SPAWN_KINDS.join(', ')})`,
    );
  }
  const stray = decisions.filter(
    (item) => item.decision !== 'spawned' && (item.agent !== undefined || item.kind !== undefined),
  );
  if (stray.length) {
    throw new CarnetError(
      'INVALID_DECISION',
      `An agent and a kind go with spawned only (finding ${stray.map((item) => item.n).join(', ')})`,
    );
  }
  const settled = override
    ? []
    : decisions.filter((item) => !isOpen(current.get(item.n) as Finding)).map((item) => item.n);
  if (settled.length) {
    throw new CarnetError(
      'FINDING_DECIDED',
      `Finding ${settled.join(', ')} of ${agent} is already decided`,
      'pass override to correct a mistake',
    );
  }
  for (const item of decisions) {
    if (item.decision === 'spawned') checkAgentName(sanitizeNote(item.agent ?? ''), kinds);
  }
  const id = requireAgentId(ctx, session, agent);
  const at = nowIso(ctx);
  // The same spawn name and kind keep the agent already linked; a reason-only correction too.
  const update = ctx.db.prepare(
    `UPDATE review_findings SET decision = ?, reason = ?, decided_at = ?, spawn_name = ?,
       spawn_kind = ?,
       spawned_agent = CASE WHEN ? = 1 AND spawn_name = ? AND spawn_kind = ? THEN spawned_agent
         ELSE NULL END
     WHERE agent_id = ? AND n = ?`,
  );
  for (const item of decisions) {
    const spawned = item.decision === 'spawned';
    const spawnName = spawned ? sanitizeNote(item.agent ?? '') : null;
    const spawnKind = spawned ? (item.kind ?? null) : null;
    update.run(
      item.decision,
      item.reason?.trim() || null,
      at,
      spawnName,
      spawnKind,
      spawned ? 1 : 0,
      spawnName,
      spawnKind,
      id,
      item.n,
    );
  }
  return listFindings(ctx, session, agent);
}

// Sent findings not yet handed to their target: one message per target per round.
export function deliverSent(ctx: Ctx, session: string, agent: string): Finding[] {
  const id = requireAgentId(ctx, session, agent);
  const due = findingsOf(ctx, id).filter(
    (finding) => finding.decision === 'sent' && finding.deliveredAt === null,
  );
  if (due.length) {
    ctx.db
      .prepare(
        "UPDATE review_findings SET delivered_at = ? WHERE agent_id = ? AND decision = 'sent' AND delivered_at IS NULL",
      )
      .run(nowIso(ctx), id);
  }
  return due;
}

export function checkSpawnLink(
  ctx: Ctx,
  reviewId: number,
  numbers: readonly number[],
  spawnName: string,
  spawnKind: string,
): void {
  const findings = findingsOf(ctx, reviewId);
  const missing = numbers.filter((n) => !findings.some((finding) => finding.n === n));
  if (missing.length) {
    throw new CarnetError(
      'FINDING_NOT_FOUND',
      `No finding ${missing.join(', ')} in that review; review_findings lists them`,
    );
  }
  const unspawned = findings.filter(
    (finding) =>
      numbers.includes(finding.n) &&
      (finding.decision !== 'spawned' ||
        finding.spawnName !== spawnName ||
        finding.spawnKind !== spawnKind),
  );
  if (unspawned.length) {
    throw new CarnetError(
      'INVALID_ATTACHMENT',
      `Finding ${unspawned.map((finding) => finding.n).join(', ')} is not spawned for ${spawnName} as ${spawnKind}`,
      `record it with review_decide spawned for ${spawnName} as ${spawnKind} first`,
    );
  }
}

export function linkSpawned(
  ctx: Ctx,
  reviewId: number,
  numbers: readonly number[],
  agentId: number,
  spawnKind: string,
): void {
  const link = ctx.db.prepare(
    `UPDATE review_findings SET spawned_agent = ?
     WHERE agent_id = ? AND n = ? AND spawned_agent IS NULL AND spawn_kind = ?`,
  );
  for (const n of numbers) link.run(agentId, reviewId, n, spawnKind);
}

export function formatFinding(finding: Finding): string {
  const location = finding.location ? ` ${finding.location}` : '';
  const fix = finding.fix ? ` (fix: ${finding.fix})` : '';
  return `${finding.n}/${finding.total} [${finding.severity}]${location} — ${finding.text}${fix}`;
}

export function renderFindings(findings: readonly Finding[]): string {
  const lines = findings.map((finding) => {
    const location = finding.location ? ` \`${finding.location}\`` : '';
    const fix = finding.fix ? `\n   Fix: ${finding.fix}` : '';
    return `${finding.n}. **${finding.severity}**${location}: ${finding.text}${fix}`;
  });
  return `## Findings\n\n${lines.join('\n')}`;
}
