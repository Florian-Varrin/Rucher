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
