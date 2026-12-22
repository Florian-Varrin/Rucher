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
  return `Not launched, the main was not told: ask it to start ${agents.join('; ')}.`;
}
