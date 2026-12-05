import { agentIdOf, requireAgentId } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';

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
// main agent and anything heavier gets its own implement agent.
export function recommendedRoute(severity: FindingSeverity, canSendBack: boolean): FindingRoute {
  if (canSendBack) return 'send back';
  return severity === 'suggestion' ? 'in main' : 'implement';
}

export interface FindingInput {
  severity: FindingSeverity;
  location?: string | undefined;
  text: string;
  fix?: string | undefined;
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
}

export interface DecisionInput {
  n: number;
  decision: FindingDecision;
  reason?: string | undefined;
}

interface FindingRow {
  n: number;
  severity: FindingSeverity;
  location: string | null;
  text: string;
  fix: string | null;
  decision: FindingDecision | null;
  reason: string | null;
}

export function isFindingDecision(value: unknown): value is FindingDecision {
  return typeof value === 'string' && (FINDING_DECISIONS as readonly string[]).includes(value);
}

// A deferred finding is put off, not settled: its review stays open.
export function isOpen(finding: { decision: FindingDecision | null }): boolean {
  return finding.decision === null || finding.decision === 'fix' || finding.decision === 'deferred';
}

const FINDING_COLUMNS = 'n, severity, location, text, fix, decision, reason';

export function listFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  pendingOnly = false,
): Finding[] {
  const id = agentIdOf(ctx, session, agent);
  if (id === undefined) return [];
  const rows = ctx.db
    .prepare(`SELECT ${FINDING_COLUMNS} FROM review_findings WHERE agent_id = ? ORDER BY n`)
    .all(id) as unknown as FindingRow[];
  const total = rows.length;
  return rows.filter((row) => !pendingOnly || isOpen(row)).map((row) => ({ ...row, total }));
}

// Numbered blocking first, so the order findings are handled in is their numbering.
export function replaceFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  inputs: readonly FindingInput[],
): Finding[] {
  const sorted = [...inputs].sort(
    (a, b) => FINDING_SEVERITIES.indexOf(a.severity) - FINDING_SEVERITIES.indexOf(b.severity),
  );
  const id = requireAgentId(ctx, session, agent);
  ctx.db.prepare('DELETE FROM review_findings WHERE agent_id = ?').run(id);
  const insert = ctx.db.prepare(
    `INSERT INTO review_findings (agent_id, n, severity, location, text, fix)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  sorted.forEach((input, index) => {
    insert.run(
      id,
      index + 1,
      input.severity,
      input.location?.trim() || null,
      input.text.trim(),
      input.fix?.trim() || null,
    );
  });
  return listFindings(ctx, session, agent);
}

export function decideFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  decisions: readonly DecisionInput[],
): Finding[] {
  const known = new Set(listFindings(ctx, session, agent).map((finding) => finding.n));
  const missing = decisions.filter((item) => !known.has(item.n)).map((item) => item.n);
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
  const id = requireAgentId(ctx, session, agent);
  const at = nowIso(ctx);
  const update = ctx.db.prepare(
    'UPDATE review_findings SET decision = ?, reason = ?, decided_at = ? WHERE agent_id = ? AND n = ?',
  );
  for (const item of decisions) {
    update.run(item.decision, item.reason?.trim() || null, at, id, item.n);
  }
  return listFindings(ctx, session, agent);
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
