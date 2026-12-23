import type { FindingData, FindingRouteOption, FindingSeverity } from '@rucher/protocol';
import { type Finding, IN_MAIN, isOpen, recommendedRoute, SEND_BACK } from '@rucher/carnet';

// The recommended route and the next ones.
const ROUTE_CHOICES = 4;

const SEVERITY_RANK: Record<FindingSeverity, number> = { blocking: 0, to_fix: 1, suggestion: 2 };

export interface FindingRouting {
  // The routes a finding can take now, in the reviewer's then order.
  routes: readonly string[];
  // A workflow run keeps its own route, whatever the reviewer proposed.
  inRun: boolean;
  // Numbers of the findings under discussion.
  discussed: readonly number[];
}

function routeOption(route: string): FindingRouteOption {
  if (route === SEND_BACK) return { route, decision: 'sent' };
  if (route === IN_MAIN) return { route, label: 'in this session', decision: 'fixed' };
  if (route.startsWith('promote ')) return { route, decision: 'promoted' };
  return { route, decision: 'spawned', kind: route };
}

// Those never asked first, by severity; one deferred in this round waits for the next unless under
// discussion.
function decideQueue(findings: readonly Finding[], discussed: readonly number[]): number[] {
  return findings
    .filter(
      (finding) =>
        isOpen(finding) &&
        finding.decision !== 'fix' &&
        (!finding.deferredThisRound || discussed.includes(finding.n)),
    )
    .sort(
      (first, second) =>
        Number(first.decision === 'deferred') - Number(second.decision === 'deferred') ||
        SEVERITY_RANK[first.severity] - SEVERITY_RANK[second.severity] ||
        first.n - second.n,
    )
    .map((finding) => finding.n);
}

/** The findings with what a client needs to decide and route them. `all` is the whole list. */
export function findingRows(
  shown: readonly Finding[],
  all: readonly Finding[],
  routing: FindingRouting,
): FindingData[] {
  const queue = decideQueue(all, routing.discussed);
  return shown.map((finding) => {
    const order = queue.indexOf(finding.n) + 1 || null;
    if (!isOpen(finding)) return { ...finding, order, recommendedRoute: null, routeOptions: [] };
    const recommended =
      recommendedRoute(routing.routes, routing.inRun ? undefined : finding.route) ?? IN_MAIN;
    const rest = routing.routes.filter((route) => route !== recommended);
    return {
      ...finding,
      order,
      recommendedRoute: recommended,
      routeOptions: [
        ...[recommended, ...rest].slice(0, ROUTE_CHOICES).map(routeOption),
        { route: 'ignore', decision: 'ignored' as const },
      ],
    };
  });
}
