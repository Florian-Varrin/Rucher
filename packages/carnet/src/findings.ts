import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';

export const FINDING_SEVERITIES = ['blocking', 'to_fix', 'suggestion'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_DECISIONS = ['fix', 'sent', 'fixed', 'ignored'] as const;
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

export function isOpen(finding: { decision: FindingDecision | null }): boolean {
  return finding.decision === null || finding.decision === 'fix';
}

export function listFindings(
  ctx: Ctx,
  session: string,
  agent: string,
  pendingOnly = false,
): Finding[] {
  const rows = ctx.db
    .prepare('SELECT * FROM review_findings WHERE session = ? AND agent = ? ORDER BY n')
    .all(session, agent) as unknown as FindingRow[];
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
  ctx.db.prepare('DELETE FROM review_findings WHERE session = ? AND agent = ?').run(session, agent);
  const insert = ctx.db.prepare(
    `INSERT INTO review_findings (session, agent, n, severity, location, text, fix)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  sorted.forEach((input, index) => {
    insert.run(
      session,
      agent,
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
  const unexplained = decisions.filter(
    (item) => item.decision === 'ignored' && !item.reason?.trim(),
  );
  if (unexplained.length) {
    throw new CarnetError(
      'REASON_REQUIRED',
      `Ignoring finding ${unexplained.map((item) => item.n).join(', ')} needs a short reason`,
    );
  }
  const at = nowIso(ctx);
  const update = ctx.db.prepare(
    'UPDATE review_findings SET decision = ?, reason = ?, decided_at = ? WHERE session = ? AND agent = ? AND n = ?',
  );
  for (const item of decisions) {
    update.run(item.decision, item.reason?.trim() || null, at, session, agent, item.n);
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
