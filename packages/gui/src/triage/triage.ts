import type {
  DecideResultData,
  FindingData,
  FindingRouteOption,
  MethodParams,
} from '@rucher/protocol';

// The triage (`docs/actions/triage.md`) on `findings.list`: pass 1 decides what to do with each
// finding, pass 2 routes those chosen for a fix.

export type Decision = MethodParams<'findings.decide'>['decisions'][number];

export function queued(findings: readonly FindingData[]): FindingData[] {
  return findings
    .filter((finding) => finding.order !== null)
    .sort((first, second) => first.order! - second.order!);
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

export function routeOption(finding: FindingData, route: string): FindingRouteOption | undefined {
  return finding.routeOptions.find((option) => option.route === route);
}

export function routeText(finding: FindingData, route: string): string {
  return routeOption(finding, route)?.label ?? route;
}

export interface RouteChoice {
  route: string;
  // A new agent's name, for a kind's route.
  name?: string;
  // An ignored finding's reason.
  reason?: string;
}

export function routeDecision(finding: FindingData, choice: RouteChoice): Decision {
  const { n } = finding;
  const option = routeOption(finding, choice.route);
  if (!option) throw new Error(`Finding ${n} cannot take the route ${choice.route}`);
  const { decision, kind } = option;
  return {
    n,
    decision,
    ...(kind ? { agent: choice.name?.trim(), kind } : {}),
    ...(decision === 'ignored' ? { reason: choice.reason?.trim() } : {}),
  };
}

// Outside a server session, nothing launches the planned agents nor tells the main.
export function plannedLine(planned: DecideResultData['planned']): string {
  const agents = planned.map(
    ({ name, kind, n }) =>
      `${name} (${kind}, ${n.length > 1 ? 'findings' : 'finding'} ${n.join(', ')})`,
  );
  return `Not launched: ask the session to start ${agents.join('; ')}.`;
}

function outcomeText(agent: string, result: DecideResultData): string {
  if (result.outcome === 'looping' && result.round) {
    return `Round ${result.round.used} of ${result.round.rounds} sent back: ${agent} stays open until its target finishes.`;
  }
  if (result.outcome === 'promoting') {
    return `${agent} keeps its findings to fix: promote it to implement.`;
  }
  if (result.outcome === 'deferred') return `${result.deferred} deferred: ${agent} stays open.`;
  if (result.outcome === 'corrected') return `Corrected: ${agent} was already closed.`;
  return `${agent} triaged: ${result.note ?? 'done'}, closed.`;
}

// What a round that ended did, in one line.
export function endLine(agent: string, result: DecideResultData): string {
  const { sent, launched, proposals, planned, askedMain } = result;
  const inMain = result.findings.filter((finding) => finding.decision === 'fixed');
  return [
    outcomeText(agent, result),
    sent.length > 0 && `Sent back: ${sent.join(', ')}.`,
    launched.length > 0 && `Launched: ${launched.join(', ')}.`,
    proposals.length > 0 && `Launch proposals ready in Waiting: ${proposals.length}.`,
    planned.length > 0 && plannedLine(planned),
    inMain.length > 0 &&
      `In this session: ${inMain.map((finding) => finding.n).join(', ')}; ${
        askedMain ? 'it is asked to fix them.' : 'it was not asked: tell it yourself.'
      }`,
  ]
    .filter(Boolean)
    .join(' ');
}
