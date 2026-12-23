import { expect, test } from 'vite-plus/test';
import type { Finding } from '@rucher/carnet';
import { findingRows } from '../src/finding-routes.ts';

function finding(n: number, patch: Partial<Finding> = {}): Finding {
  return {
    n,
    total: 6,
    severity: 'to_fix',
    location: null,
    text: `Finding ${n}`,
    fix: null,
    decision: null,
    reason: null,
    route: null,
    spawnName: null,
    spawnKind: null,
    spawnedAgent: null,
    deliveredAt: null,
    deferredThisRound: false,
    ...patch,
  };
}

const routes = ['send back', 'in main', 'implement', 'promote implement', 'research'];

test('the queue takes blocking first, deferred earlier last, and leaves this round deferred', () => {
  const all = [
    finding(1, { severity: 'suggestion' }),
    finding(2, { decision: 'deferred', severity: 'blocking' }),
    finding(3, { severity: 'blocking' }),
    finding(4, { decision: 'deferred', deferredThisRound: true }),
    finding(5, { decision: 'fix' }),
    finding(6, { decision: 'ignored' }),
  ];
  const queue = (discussed: number[]) =>
    findingRows(all, all, { routes, inRun: false, discussed })
      .filter((row) => row.order !== null)
      .sort((first, second) => first.order! - second.order!)
      .map((row) => row.n);
  expect(queue([])).toEqual([3, 1, 2]);
  expect(queue([4])).toEqual([3, 1, 2, 4]);
});

test('the proposed route comes first unless a run keeps its own, and ignore closes the list', () => {
  const all = [finding(1, { route: 'implement' }), finding(2, { decision: 'sent' })];
  const [free] = findingRows(all, all, { routes, inRun: false, discussed: [] });
  expect(free!.recommendedRoute).toBe('implement');
  expect(free!.routeOptions).toEqual([
    { route: 'implement', decision: 'spawned', kind: 'implement' },
    { route: 'send back', decision: 'sent' },
    { route: 'in main', label: 'in this session', decision: 'fixed' },
    { route: 'promote implement', decision: 'promoted' },
    { route: 'ignore', decision: 'ignored' },
  ]);
  const [run, decided] = findingRows(all, all, { routes, inRun: true, discussed: [] });
  expect(run!.recommendedRoute).toBe('send back');
  expect(decided).toMatchObject({ order: null, recommendedRoute: null, routeOptions: [] });
});
