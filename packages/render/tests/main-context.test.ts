import { expect, test } from 'vite-plus/test';
import type { MainContextItem } from '@rucher/carnet';
import { renderMainContext } from '../src/main-context.ts';

let next = 1;
function item(kind: string, agentId: number | null, data: unknown, actor: string | null = null) {
  const id = next++;
  return {
    id,
    session: 's',
    kind,
    agentId,
    data,
    actor,
    createdAt: '2026-12-18T00:00:00.000Z',
    deliveredAt: null,
    via: null,
    line: null,
    text: null,
  } satisfies MainContextItem;
}

test("an agent's events merge into one line, with an injected report after it", () => {
  const rendered = renderMainContext([
    item('agent.launched', 1, { name: 'cache', kind: 'plan', mode: 'fork', task: 'Cache' }, 'gui'),
    item('agent.ended', 2, {
      name: 'check',
      status: 'review',
      produced: ['findings'],
      findings: 4,
      blocking: 1,
    }),
    item(
      'agent.injected',
      1,
      { name: 'cache', part: 'plan outline', text: '1. Add the cache\n' },
      'gui',
    ),
    item('agent.ended', 1, {
      name: 'cache',
      status: 'answer',
      produced: [],
      questions: 2,
      recommendedThen: 'implement',
    }),
    item('server.note', null, null),
  ]);
  expect(rendered.lines).toEqual([
    'agent cache launched by the human (gui) · plan · fork · task: Cache; then report injected by the human (gui) (plan outline), below; then ended · answer · 2 questions · recommends implement · waits on the human\n1. Add the cache',
    'agent check ended · review · findings · 4 findings, 1 blocking · waits on the human',
    'server.note',
  ]);
  expect(rendered.text).toBe(`<rucher-context>\n${rendered.lines.join('\n')}\n</rucher-context>`);
});

test('past the limit, the rest is a count of events', () => {
  const items = [1, 2, 3].flatMap((agent) => [
    item('agent.launched', agent, {
      name: `a${agent}`,
      kind: 'research',
      mode: 'cold',
      task: null,
    }),
    item('agent.ended', agent, { name: `a${agent}`, status: 'blocked', produced: [] }),
  ]);
  expect(renderMainContext(items, 1).lines).toEqual([
    'agent a1 launched · research · cold; then blocked · waits on the human',
    '+4 events: agent_list for the rest',
  ]);
});

test('a later event settles what an earlier one left waiting on the human', () => {
  const rendered = renderMainContext([
    item('agent.ended', 1, { name: 'look', status: 'answer', produced: [], questions: 2 }),
    item('questions.answered', 1, { name: 'look', answered: 1, later: 0, open: 1, status: null }),
    item('agent.ended', 2, { name: 'check', status: 'review', produced: ['findings'] }),
    item(
      'findings.triaged',
      2,
      {
        name: 'check',
        decided: 2,
        toDecide: 0,
        toRoute: 0,
        deferred: 0,
        outcome: 'closed',
        note: '1 sent, 1 ignored',
        sent: 1,
        target: 'cache',
      },
      'gui',
    ),
    item('agent.ended', 3, { name: 'probe', status: 'blocked', produced: [] }),
    item('agent.closed', 3, { name: 'probe', reason: 'redis is back' }, 'gui'),
    item('questions.answered', 4, {
      name: 'plan',
      answered: 3,
      later: 1,
      open: 0,
      status: 'apply',
    }),
  ]);
  expect(rendered.lines).toEqual([
    'agent look ended · answer · 2 questions; then 1 question answered · 1 still open · waits on the human',
    'agent check ended · review · findings; then triaged by the human (gui) · 1 sent, 1 ignored, closed · 1 finding sent to cache',
    'agent probe blocked; then closed by the human (gui): redis is back',
    'agent plan 3 questions answered · 1 put off · next: apply',
  ]);
});

test('a triage still pending waits on the human; a sent-back round stays open', () => {
  const base = { name: 'check', toRoute: 1, deferred: 0, sent: 0 };
  expect(
    renderMainContext([
      item('findings.triaged', 1, { ...base, decided: 1, toDecide: 2, outcome: 'pending' }),
    ]).lines,
  ).toEqual(['agent check 1 finding decided · 2 to decide, 1 to route · waits on the human']);
  expect(
    renderMainContext([
      item('findings.triaged', 2, {
        ...base,
        decided: 1,
        toDecide: 0,
        outcome: 'looping',
        round: { used: 1, rounds: 3 },
        sent: 1,
        target: 'cache',
      }),
    ]).lines,
  ).toEqual(['agent check triaged · round 1 of 3 sent back, stays open · 1 finding sent to cache']);
});

test('an agent that closed as it ended waits on nobody', () => {
  const rendered = renderMainContext([
    item('agent.ended', 1, { name: 'check', status: 'closed', produced: ['report'] }),
  ]);
  expect(rendered.text).toContain('agent check ended, nothing to triage or apply, closed · report');
  expect(rendered.text).not.toContain('waits on');
});

test('a removed workflow names the reviewers that sent all their findings', () => {
  const run = { id: 3, name: 'feature', agents: ['cart', 'check'], next: [] };
  const line = (recheck: [string, string][]) =>
    renderMainContext([
      item('workflows.removed', null, { runs: [{ ...run, recheck }] }),
    ])!.lines.join('\n');
  expect(line([['check', 'cart']])).toContain(
    'check sent all its findings to cart: once cart has handed in, message it to check again, or close it to free cart',
  );
  expect(line([])).not.toContain('findings');
});
