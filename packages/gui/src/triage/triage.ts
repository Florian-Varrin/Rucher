import {
  type FindingData,
  type FindingSeverity,
  KIND_ALIASES,
  type MethodParams,
} from '@rucher/protocol';
import type { KindRow } from '../launch/launch.ts';

// The interactive mode's triage (`docs/actions/triage.md`) on `findings.list`: pass 1 decides
// what to do with each finding, pass 2 routes those chosen for a fix.

export type Decision = MethodParams<'findings.decide'>['decisions'][number];

export const SEND_BACK = 'send back';
export const IN_MAIN = 'in main';
export const IGNORE = 'ignore';
// A route's choices in pass 2: the recommended one, then the next ones up to four.
const ROUTE_CHOICES = 4;

const SEVERITY_RANK: Record<FindingSeverity, number> = { blocking: 0, to_fix: 1, suggestion: 2 };

export function isOpen(finding: FindingData): boolean {
  return finding.decision === null || finding.decision === 'fix' || finding.decision === 'deferred';
}

// No decision yet, blocking first, then those deferred in an earlier round; those deferred in this
// round wait for the next one unless under discussion.
export function toDecide(
  findings: readonly FindingData[],
  discussing: readonly number[],
): FindingData[] {
  return findings
    .filter(
      (finding) =>
        isOpen(finding) &&
        finding.decision !== 'fix' &&
        (!finding.deferredThisRound || discussing.includes(finding.n)),
    )
    .sort(
      (first, second) =>
        Number(first.decision === 'deferred') - Number(second.decision === 'deferred') ||
        SEVERITY_RANK[first.severity] - SEVERITY_RANK[second.severity] ||
        first.n - second.n,
    );
}

// The block the human clicked while it is still to decide, else the first.
export function currentFinding(
  deciding: readonly FindingData[],
  picked: number | null,
): FindingData | undefined {
  return deciding.find((finding) => finding.n === picked) ?? deciding[0];
}

export function toRoute(findings: readonly FindingData[]): FindingData[] {
  return findings.filter((finding) => finding.decision === 'fix');
}

// In a workflow run the run's route wins; else the reviewer's when it still applies.
export function recommendedRoute(
  routes: readonly string[],
  finding: FindingData,
  inRun: boolean,
): string | undefined {
  const proposed = inRun ? null : finding.route;
  return proposed && routes.includes(proposed) ? proposed : routes[0];
}

export function routeChoices(routes: readonly string[], recommended: string | undefined): string[] {
  const rest = routes.filter((route) => route !== recommended);
  return [...(recommended ? [recommended] : []), ...rest].slice(0, ROUTE_CHOICES);
}

// The reviewer keeps the finding and fixes it once promoted.
export function isPromoteRoute(route: string): boolean {
  return route.startsWith('promote ');
}

export function isAgentRoute(route: string): boolean {
  return route !== SEND_BACK && route !== IN_MAIN && route !== IGNORE && !isPromoteRoute(route);
}

export function kindWords(kinds: readonly Pick<KindRow, 'name' | 'abbr'>[]): Set<string> {
  return new Set([
    ...kinds.flatMap((row) => [row.name, ...(row.abbr ? [row.abbr] : [])]),
    ...KIND_ALIASES,
  ]);
}

// A short agent name from the finding's location, without a kind word (Carnet refuses one).
export function spawnName(
  finding: FindingData,
  kindWords: ReadonlySet<string> = new Set(),
): string {
  const file = finding.location?.split(':')[0]?.split('/').pop() ?? '';
  const stem = file
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !kindWords.has(word))
    .join('-');
  return stem ? `fix-${stem}` : `fix-${finding.n}`;
}

export interface RouteChoice {
  route: string;
  // A new agent's name, for a kind's route.
  name?: string;
  // An ignored finding's reason.
  reason?: string;
}

export function routeDecision(n: number, choice: RouteChoice): Decision {
  if (choice.route === IGNORE) return { n, decision: 'ignored', reason: choice.reason?.trim() };
  if (choice.route === SEND_BACK) return { n, decision: 'sent' };
  if (choice.route === IN_MAIN) return { n, decision: 'fixed' };
  if (isPromoteRoute(choice.route)) return { n, decision: 'promoted' };
  return { n, decision: 'spawned', agent: choice.name?.trim(), kind: choice.route };
}

export interface PlannedAgent {
  name: string;
  kind: string;
  n: number[];
}

// The new agents the round routed to and nobody launched yet, one per name.
export function plannedAgents(findings: readonly FindingData[]): PlannedAgent[] {
  const planned = new Map<string, PlannedAgent>();
  for (const finding of findings) {
    if (finding.decision !== 'spawned' || finding.spawnedAgent !== null) continue;
    if (!finding.spawnName || !finding.spawnKind) continue;
    const key = `${finding.spawnName}\u0000${finding.spawnKind}`;
    const agent = planned.get(key) ?? {
      name: finding.spawnName,
      kind: finding.spawnKind,
      n: [],
    };
    agent.n.push(finding.n);
    planned.set(key, agent);
  }
  return [...planned.values()];
}

export function launchParams(
  session: string,
  review: string,
  agent: PlannedAgent,
): MethodParams<'agent.create'> {
  return {
    session,
    name: agent.name,
    kind: agent.kind,
    task: `Fix finding${agent.n.length === 1 ? '' : 's'} ${agent.n.join(', ')} of ${review}`,
    attachments: [{ type: 'findings', review, n: agent.n }],
  };
}

// What the main is asked when findings are fixed in main.
export function inMainMessage(review: string, findings: readonly FindingData[]): string {
  const lines = findings.map((finding) => {
    const where = finding.location ? ` ${finding.location}` : '';
    const fix = finding.fix ? ` (fix: ${finding.fix})` : '';
    return `${finding.n}. [${finding.severity}]${where}: ${finding.text}${fix}`;
  });
  return [`Fix in main, one at a time, these findings of ${review}:`, ...lines].join('\n');
}
