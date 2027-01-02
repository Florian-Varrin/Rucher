import { expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import kindsList from '@rucher/protocol/fixtures/kinds.list.json' with { type: 'json' };
import launchSuggest from '@rucher/protocol/fixtures/launch.suggest.json' with { type: 'json' };
import {
  createParams,
  emptyForm,
  type KindRow,
  formFromProposal,
  launchOptions,
  moveActive,
  sameChain,
  requestedProposals,
  requestedLine,
  requestParams,
  type Suggestion,
  modelChoices,
  suggestParams,
  summaryLine,
  targetLabel,
  targetOptions,
  thenChoices,
} from '../src/launch/launch.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';
const suggestion = launchSuggest.response.result as Suggestion;

test('the proposal asks launch.suggest only once a kind is picked', () => {
  const form = { ...emptyForm(), task: ' Cache ' };
  expect(suggestParams(SESSION, form)).toBeNull();
  expect(suggestParams(SESSION, { ...form, pick: 'plan', effort: 'high' })).toEqual({
    session: SESSION,
    kind: 'plan',
    effort: 'high',
    task: 'Cache',
  });
  const then = [{ kind: 'review', via: 'spawn' as const }];
  expect(suggestParams(SESSION, { ...form, pick: 'implement', then }, '')).toMatchObject({
    then,
    mission: '',
  });
  expect(suggestParams(SESSION, { ...form, pick: 'implement' })).not.toHaveProperty('mission');
});

test('agent.create takes the suggested mode, and the mission only when cold', () => {
  const form = {
    ...emptyForm(),
    task: 'Add a cache',
    name: 'cache',
    pick: 'implement',
    mission: 'The mission',
    repo: 'shop-api',
  };
  expect(createParams(SESSION, form, suggestion)).toEqual({
    session: SESSION,
    name: 'cache',
    kind: 'implement',
    mode: 'cold',
    repo: 'shop-api',
    mission: 'The mission',
  });
  expect(createParams(SESSION, { ...form, label: ' Cache ' }, suggestion)).toMatchObject({
    task: 'Cache',
  });
  const then = [{ kind: 'review', via: 'spawn' as const }];
  expect(createParams(SESSION, { ...form, then }, suggestion)).toMatchObject({ then });
  expect(createParams(SESSION, form, { ...suggestion, mode: 'fork' })).not.toHaveProperty(
    'mission',
  );
});

test('the targets and the chains come from the suggestion', () => {
  expect(['main', 'redis-plan'].map(targetLabel)).toEqual(['uncommitted changes', 'redis-plan']);
  expect(targetOptions(suggestion, null)).toEqual(['main', 'redis-plan']);
  expect(targetOptions(suggestion, 'busy')).toEqual(['main', 'redis-plan', 'busy']);
  expect(targetOptions(null, null)).toEqual([]);
  const chain = { label: 'implement → review', then: [{ kind: 'review', via: 'spawn' as const }] };
  const offered = { ...suggestion, chains: [chain], thenLabel: null };
  expect(thenChoices(offered, null)).toEqual([chain]);
  expect(thenChoices({ ...offered, thenLabel: chain.label }, chain.then)).toEqual([chain]);
  const other = [{ kind: 'review', via: 'spawn' as const, loop: { rounds: 2 } }];
  expect(
    thenChoices({ ...offered, thenLabel: 'implement → review (loop)' }, other).map(
      (item) => item.label,
    ),
  ).toEqual(['implement → review (loop)', 'implement → review']);
  expect(sameChain(other, [{ kind: 'review', via: 'spawn', loop: { rounds: 3 } }])).toBe(false);
  expect(sameChain(other, [{ kind: 'review', via: 'spawn', loop: { rounds: 2 } }])).toBe(true);
  expect(thenChoices(null, chain.then)).toEqual([]);
});

test('the summary reads as the interactive proposal', () => {
  const form = { ...emptyForm(), name: 'cache' };
  expect(summaryLine(form, suggestion)).toBe(
    'cache · implement · cold · claude-code/opus · high · session ctx 212k',
  );
  expect(summaryLine(form, { ...suggestion, chain: 'plan-implement', mainContext: null })).toBe(
    'cache · plan-implement › implement · cold · claude-code/opus · high',
  );
});

async function launcherOnMock() {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  return { launcher, rpc };
}

test('a cold launch is pre-filled, keeps the human edits and creates the agent', async () => {
  const { launcher, rpc } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', { task: 'Review the cache' });
  const { state } = launcher;
  expect(state.kinds.map((row) => row.name)).not.toContain('audit');
  expect(state.suggestion).toBeNull();
  expect(await launcher.launch()).toBeNull();
  expect(state.error).toBe('Pick a kind');

  await launcher.open(SESSION, 'shop', { task: 'Review the cache', pick: 'review' });
  expect(state.step).toBe('request');
  await launcher.direct();
  expect(state.step).toBe('proposal');
  expect(state.form.label).toBe('Review the cache');
  expect(state.form.name).toBe('review-the-cache');
  expect(state.suggestion?.mode).toBe('cold');
  expect(state.form.mission).toBe('Review the cache.');
  launcher.setMission('Check the TTLs only.');
  launcher.setTask('Review the cache keys');
  launcher.setName('ttl-review');

  const result = await launcher.launch();
  expect(state.form.mission).toBe('Check the TTLs only.');
  expect(result?.agent.name).toBe('ttl-review');
  expect(state.session).toBeNull();
  const snapshot = await rpc.request('state.snapshot', {});
  expect(snapshot.workspaces[0]!.sessions[0]!.agents.map((agent) => agent.name)).toEqual([
    'redis-client',
    'redis-plan',
    'redis-review',
    'redis-impl',
    'redis-survey',
    'redis-bench',
    'ttl-review',
  ]);
});

test('ask the main stores a launch request and closes the proposal', async () => {
  const { launcher } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  const proposal = await launcher.ask();
  expect(proposal).toBeGreaterThan(0);
  expect(launcher.state.session).toBeNull();
});

test('a spawn from a finished agent takes the server name for the task it is given', async () => {
  const { launcher } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', {
    pick: 'review',
    target: 'redis-client',
    spawn: true,
  });
  expect(launcher.state.step).toBe('proposal');
  expect(launcher.state.form.pick).toBe('review');
  launcher.setTask('Review the redis-client keys');
  await vi.waitFor(() => expect(launcher.state.form.name).toBe('review-the-redis'));
  launcher.setName('mine');
  launcher.setTask('Review the cache');
  await vi.waitFor(() => expect(launcher.state.form.label).toBe('Review the cache'));
  expect(launcher.state.form.name).toBe('mine');
});

test('a blank mission and a missing repo are the server problems the proposal shows', async () => {
  const { launcher } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', { task: 'Review the cache', pick: 'review' });
  await launcher.direct();
  expect(launcher.problem()).toBeNull();
  launcher.setMission('');
  launcher.changed();
  await vi.waitFor(() =>
    expect(launcher.state.suggestion?.problems).toContain(
      'A cold agent does not see the conversation: it needs a mission',
    ),
  );
  await vi.waitFor(() => expect(launcher.state.pending).toBe(false));
  expect(launcher.problem()).toBe('A cold agent does not see the conversation: it needs a mission');
});

test('the mock main prepares the requested proposal, and a dismissed proposal goes', async () => {
  const { rpc } = await launcherOnMock();
  const { proposal } = await rpc.request('launch.request', {
    session: SESSION,
    instruction: 'Audit the TTLs. Then report.',
    kind: 'research',
  });
  const proposalsNow = async () => {
    const snapshot = await rpc.request('state.snapshot', {});
    return snapshot.workspaces[0]!.sessions.find((view) => view.id === SESSION)!.proposals;
  };
  expect(await proposalsNow()).toMatchObject([{ id: proposal, status: 'requested', fields: null }]);
  await vi.waitFor(async () => {
    expect(await proposalsNow()).toMatchObject([
      { id: proposal, status: 'ready', fields: { task: 'Audit the TTLs.', kind: 'research' } },
    ]);
  });
  await rpc.request('launch.dismiss', { session: SESSION, proposal });
  expect(await proposalsNow()).toEqual([]);
});

test('the window dismisses at once through the dismissal it is given', async () => {
  const dismissed: unknown[] = [];
  let refuse!: (error: Error) => void;
  const launcher = createLauncher((session, proposal) => {
    dismissed.push([session, proposal]);
    return new Promise((_, reject) => (refuse = reject));
  });
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Review the cache', pick: 'review' });
  await launcher.direct();
  launcher.state.proposal = 7;
  const gone = launcher.dismiss();
  expect([launcher.state.session, dismissed]).toEqual([null, [[SESSION, 7]]]);
  refuse(new Error('no'));
  expect(await gone).toBe(false);
});

test('the list holds every kind, after leaving the choice to the main', () => {
  const kinds = kindsList.response.result.kinds as KindRow[];
  expect(launchOptions(kinds).map((option) => option.name)).toEqual([
    '',
    ...kinds.map((row) => row.name),
  ]);
});

test('the arrows stop at the ends of the list', () => {
  expect(moveActive(0, -1, 3)).toBe(0);
  expect(moveActive(0, 1, 3)).toBe(1);
  expect(moveActive(2, 1, 3)).toBe(2);
  expect(moveActive(0, 1, 0)).toBe(-1);
});

test('the request carries the instruction, the pick and the attachments', () => {
  const form = { ...emptyForm(), task: ' Audit the TTLs ' };
  expect(requestParams(SESSION, form)).toEqual({ session: SESSION, instruction: 'Audit the TTLs' });
  expect(
    requestParams(SESSION, {
      ...form,
      pick: 'research',
      attachments: [{ type: 'doc', path: '/s.md' }],
    }),
  ).toEqual({
    session: SESSION,
    instruction: 'Audit the TTLs',
    kind: 'research',
    attachments: [{ type: 'doc', path: '/s.md' }],
  });
  expect(requestParams(SESSION, emptyForm())).toBeNull();
});

test('a ready proposal fills the form, and the launch carries the proposal', () => {
  const proposal = {
    id: 7,
    status: 'ready' as const,
    request: { instruction: 'Audit the TTLs. Then report.' },
    label: 'Audit the TTLs.',
    problem: null,
    fields: {
      name: 'ttl-audit',
      task: 'Audit the TTLs',
      kind: 'research',
      mode: 'cold' as const,
      model: 'opus',
      mission: 'Read the cache code.',
    },
    createdAt: '2026-01-01T00:00:00Z',
  };
  const form = formFromProposal(proposal);
  expect(form).toMatchObject({
    task: 'Audit the TTLs. Then report.',
    label: 'Audit the TTLs',
    name: 'ttl-audit',
    pick: 'research',
    mode: 'cold',
    model: 'opus',
    mission: 'Read the cache code.',
  });
  expect(createParams(SESSION, form, suggestion, 7)).toMatchObject({
    name: 'ttl-audit',
    task: 'Audit the TTLs',
    kind: 'research',
    model: 'opus',
    mission: 'Read the cache code.',
    proposal: 7,
  });
  expect(createParams(SESSION, form, suggestion)).not.toHaveProperty('proposal');
  expect(
    requestedProposals({ proposals: [{ ...proposal, status: 'requested', fields: null }] }),
  ).toHaveLength(1);
  expect(requestedLine({ ...proposal, status: 'requested', fields: null })).toBe(
    'preparing · Audit the TTLs.',
  );
});

test('the model is chosen from the list, keeping one the list lacks', () => {
  expect(modelChoices(suggestion, '').map((model) => model.id)).toEqual([
    'opus',
    'sonnet',
    'haiku',
  ]);
  expect(modelChoices(suggestion, 'custom-x')[0]).toEqual({ id: 'custom-x', label: 'custom-x' });
  expect(modelChoices(null, '')).toEqual([]);
});

test("a proposal's destination is sent on with the launch", () => {
  const destination = { name: 'feature/carts', from: 'develop' };
  const form = formFromProposal({
    id: 7,
    status: 'ready',
    request: { instruction: 'Add carts' },
    label: 'Add carts',
    fields: { name: 'carts', task: 'Add carts', destination },
    problem: null,
    createdAt: '2026-01-01T00:00:00Z',
  });
  expect(createParams(SESSION, form, suggestion, 7)).toMatchObject({ destination });
  expect(createParams(SESSION, emptyForm(), suggestion)).not.toHaveProperty('destination');
});
