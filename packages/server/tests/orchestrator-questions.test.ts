import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test } from 'vite-plus/test';
import { openCarnetStore } from '@rucher/core';
import { Leaders } from '../src/leaders.ts';
import type { FakeRunner } from './fake-harness.ts';
import {
  cleanups,
  step,
  plan,
  TWO,
  KEPT,
  soon,
  quiet,
  boot,
  busy,
  release,
  type Booted,
  research,
  jobLine,
  held,
} from './orchestrator-fixture.ts';

const QUESTION = { text: 'Which store?', recommendation: 'redis' };

// A research hands in no question.
const asking = (...steps: string[]) => plan(...steps).replaceAll('kind: research', 'kind: free');

test('a question its turn left open becomes the user’s, while the other step goes on', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.started('bravo');
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect
    .poll(async () => (await s.pending()).find((item) => item.agent === 'alpha')?.expected, soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  expect(item.job).not.toBeNull();
  expect(item.passedUp).toMatchObject({ by: 'orchestrator' });
  expect(s.agent('bravo').status).toBe('running');
});

// Within whatever turn is under way.
async function callAs(runner: FakeRunner, name: string, args: Record<string, unknown>) {
  const { url, token } = runner.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const result = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  return JSON.stringify(result.content);
}

test('a report its own answer left open is the user’s at the end of the same turn', async () => {
  const s = await boot();
  await s.led(KEPT.replaceAll('kind: research', 'kind: free'));
  await s.started('bravo');
  s.host.harness.holdAgents = true;
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  const lead = s.runnersOf(s.lead().name).at(-1)!;
  await lead.read('mid-turn');
  await quiet();
  const view = async () => {
    const { workspaces } = await s.client().request('state.snapshot', {});
    const found = workspaces.flatMap((one) => one.sessions).find((one) => one.id === s.id)!;
    const agent = found.agents.find((one) => one.name === 'alpha')!;
    const waits = found.waiting.some((one) => one.name === 'alpha');
    return { waits, expected: agent.expected, action: agent.actionText };
  };
  expect(await view()).toEqual({
    waits: false,
    expected: 'orchestrator',
    action: '→ orchestrator',
  });
  const answers = [{ n: 1, answer: QUESTION.recommendation }];
  await callAs(lead, 'agent_answer', { name: 'alpha', answers });
  const item = async () => (await s.pending()).find((entry) => entry.agent === 'alpha');
  expect((await item())!.type).not.toBe('question');
  lead.holding = false;
  lead.report({ type: 'turn-end', reason: 'done' });
  await expect
    .poll(async () => (await item())?.expected, soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
  expect(await view()).toMatchObject({ waits: true, expected: undefined });
});

test('an orchestrator answers its steps, never a planner beside them', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.client().request('agent.create', {
    session: s.id,
    name: 'next',
    task: 't',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan more',
    job: s.agent('alpha').job,
  });
  await s.started('next');
  await s.handIn('next', { questions: [QUESTION] }, TWO);
  s.host.harness.holdAgents = true;
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(0);
  const lead = s.runnersOf(s.lead().name).at(-1)!;
  await lead.read('mid-turn');
  const expected = async (name: string) =>
    (await s.pending()).find((item) => item.agent === name)?.expected;
  expect(await expected('next')).toEqual({
    who: 'human',
    why: 'no approved step covers the question',
  });
  const answers = [{ n: 1, answer: 'memory' }];
  const next = { name: 'next', answers };
  expect(await callAs(lead, 'agent_answer', next)).toContain('Waiting on the user');
  const alpha = await callAs(lead, 'agent_answer', { name: 'alpha', answers });
  expect(alpha).not.toContain('Waiting on');
  const given = () =>
    s.db((open) =>
      open
        .prepare(
          `SELECT name, answered_by AS by FROM agent_questions
           JOIN agents ON agents.id = agent_id ORDER BY name`,
        )
        .all(),
    );
  expect(given()).toEqual([
    { name: 'alpha', by: 'orchestrator' },
    { name: 'next', by: null },
  ]);
  lead.holding = false;
  s.host.harness.holdAgents = false;
  lead.report({ type: 'turn-end', reason: 'done' });
  await quiet();
  // What the user tells it in its own thread is theirs.
  await s.call('agent_answer', next);
  expect(given()[1]).toEqual({ name: 'next', by: 'relayed-orchestrator' });
});

test('a gesture the orchestrator may not make waits, survives a restart and runs on a yes', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  const said = await s.call('agent_drop', { name: 'alpha', reason: 'not needed' });
  expect(said).toContain('Waiting on the user, not done: close alpha');
  expect(s.agent('alpha').status).not.toBe('closed');
  const item = (await held(s))!;
  expect(item).toMatchObject({
    what: 'close alpha',
    title: 'Waiting to close alpha',
    options: [{ label: 'Run: close alpha' }, { label: "Don't" }],
    expected: { who: 'human' },
    passedUp: { by: 'orchestrator', why: 'autonomy.gestures.launch is human' },
  });
  expect(item.text).toContain('step s1');
  await s.restart();
  expect((await held(s))?.id).toBe(item.id);
  await s.reply(item.id, 'gesture:run');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('closed');
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('The user agreed to close alpha');
  expect(await held(s)).toBeUndefined();
  const journal = s.db(
    (open) =>
      open.prepare("SELECT authorised_by FROM events WHERE type = 'gesture'").all() as {
        authorised_by: string | null;
      }[],
  );
  expect(journal.map((line) => line.authorised_by)).toContain('human');
});

for (const restarted of [false, true]) {
  const when = restarted ? ', after a restart' : '';
  test(`a refused close hands the report to the user at once, with a notice${when}`, async () => {
    const s = await boot();
    await s.led(KEPT);
    await s.handIn('alpha');
    await s.call('agent_drop', { name: 'alpha', reason: 'not needed' });
    if (restarted) await s.restart();
    const notices: string[] = [];
    s.client().on('attention', ({ agent }) => agent && notices.push(agent));
    await s.client().request('state.subscribe', {});
    const report = async () => (await s.pending()).find((entry) => entry.agent === 'alpha');
    expect(await report()).toBeUndefined();

    await s.reply((await held(s))!.id, 'gesture:refuse');

    expect(await report()).toMatchObject({
      type: 'report',
      expected: { who: 'human', why: 'the user refused it' },
      passedUp: { by: 'orchestrator' },
    });
    await expect.poll(() => notices, soon).toContain('alpha');
  });
}

test('a held gesture whose agent the user closed is withdrawn with a sentence', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  await s.call('agent_drop', { name: 'alpha' });
  expect(await held(s)).toBeDefined();
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => held(s), soon).toBeUndefined();
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('was withdrawn');
});

test('two answers at once send the agent back once, with both', async () => {
  const s = await boot();
  await s.approve(asking(step('s1', 'alpha')));
  await s.started('alpha');
  await s.handIn('alpha', {
    questions: [QUESTION, { text: 'For how long?', recommendation: 'a day' }],
  });
  const answer = (n: number, text: string) =>
    s.client().request('questions.answer', {
      session: s.id,
      agent: 'alpha',
      answers: [{ n, answer: text }],
    });
  await Promise.all([answer(1, 'memory'), answer(2, 'a week')]);
  await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
  await expect.poll(() => s.sent('alpha').join('\n'), soon).toContain('2. a week');
  expect(s.sent('alpha').join('\n')).toContain('1. memory');
});

test('the session learns what the user answered in a job it does not lead, in no turn', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.handIn('alpha', { questions: [QUESTION] });
  const turns = s.main().sent.length;
  await s.client().request('questions.answer', {
    session: s.id,
    agent: 'alpha',
    answers: [{ n: 1, answer: 'memory' }],
  });
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('1. memory');
  await quiet();
  expect(s.main().sent).toHaveLength(turns);
  await s.say('go on');
  const read = s.main().sent.at(-1)!.text;
  expect(read).toContain('agent alpha 1 question answered by the human');
  expect(read).toContain('1. memory · told to the orchestrator of job');
});

test('a session the server woke cannot open a job on its own: job_start waits', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  });
  await s.started('look');
  // The woken turn stays open: its wake is left unread.
  s.main().holding = true;
  await s.handIn('look');
  await expect
    .poll(() => s.main().unread.at(-1)?.text ?? '', soon)
    .toMatch(/^(<rucher-context>[\s\S]*)?<rucher-wake/);
  const { url, token } = s.main().opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.unshift(() => mcp.close());
  const said = await mcp.callTool({
    name: 'job_start',
    arguments: {
      title: 'Export CSV',
      words: 'go on',
      steps: [research('s1', 'alpha'), research('s2', 'bravo')],
    },
  });
  expect(JSON.stringify(said.content)).toContain('Waiting on the user');
  expect(await held(s)).toMatchObject({ title: 'Waiting to launch job "Export CSV"' });
  expect(s.leads()).toEqual([]);
});

test('room that frees up is the orchestrator’s to give', async () => {
  // Room for one of these at a time.
  const s = await boot({ points: 2 });
  const three = [step('s1', 'alpha'), step('s2', 'bravo'), step('s3', 'charlie')];
  await s.approve(
    plan(...three.map((one) => one.replace('kind: research', 'kind: research, level: 2'))),
  );
  await s.started('alpha');
  await s.handIn('alpha');
  const questions = () =>
    s
      .sent(s.lead().name)
      .filter((text) => text.startsWith('<rucher-wake') && text.includes('"pick"'));
  await expect.poll(() => questions().length, soon).toBe(1);
  expect(questions()[0]).toContain('- bravo: 100% of the machine');
  expect(questions()[0]).toContain('- charlie: 100% of the machine');
  expect((await s.pending()).filter((item) => item.agent === s.lead().name)).toEqual([]);
  const answer = await s.call('agent_update', { name: s.lead().name, pick: ['charlie'] });
  expect(answer).toContain('Noted');
  await s.started('charlie');
  await quiet();
  expect(s.runnersOf('bravo')).toEqual([]);
  expect(questions()).toHaveLength(1);
});

test('it is not asked to choose while cut agents of its session come back', async () => {
  const s = await boot();
  await s.led();
  const store = openCarnetStore({ env: s.host.env });
  cleanups.unshift(() => store.close());
  let resuming = true;
  const sent: string[] = [];
  const leaders = new Leaders({
    store,
    isOpen: () => true,
    resuming: () => resuming,
    blocked: () => false,
    agents: {
      hasProcess: () => true,
      comingBack: () => false,
      send: (_id: number, message: { text: string }) => {
        sent.push(message.text);
        return Promise.resolve();
      },
    },
  } as unknown as ConstructorParameters<typeof Leaders>[0]);

  expect(leaders.ask(s.lead().id, 'which first?')).toBe(false);
  expect(sent).toEqual([]);
  resuming = false;
  expect(leaders.ask(s.lead().id, 'which first?')).toBe(true);
  expect(sent).toEqual(['which first?']);
});

const listedMoves = async (s: Booted) =>
  (await jobLine(s))?.block!.groups.flatMap((group) => group.lines.map((line) => line.text)) ?? [];

const skipStep = (s: Booted, step: string) =>
  s.client().request('job.step', { session: s.id, job: 1, step, action: 'skip' });

const THREE = plan(step('s1', 'alpha'), step('s2', 'bravo'), step('s3', 'charlie', ', deps: [s1]'));

test('a step skipped after a restart, the session not reopened, is in the block', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.reboot();
  await skipStep(s, 's3');
  await expect.poll(() => listedMoves(s), soon).toContain('step s3 skipped');
});

test('what changed just before the server was killed is told once at the next start', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.reboot(() =>
    s.db((open) => open.exec("UPDATE job_steps SET status = 'skipped' WHERE id = 's3'")),
  );
  const skips = async () =>
    (await listedMoves(s)).filter((text) => text === 'step s3 skipped').length;
  await expect.poll(skips, soon).toBe(1);
  await s.reboot();
  await quiet();
  expect(await skips()).toBe(1);
});

test('a job that ended before moves were kept shows its agents’ lines', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.handIn('alpha');
  await s.reboot(() =>
    s.db((open) => open.exec("DELETE FROM events WHERE type IN ('job_move', 'job_seen')")),
  );
  await quiet();
  const [line] = (await s.client().request('chat.history', { session: s.id })).jobs!;
  expect(line!.block).toBeUndefined();
  expect(line!.events.length).toBeGreaterThan(0);
});

test('the steps a launch adds with `then` have their moves too', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'survey',
    task: 'Survey the cache',
    kind: 'research',
    mode: 'cold',
    mission: 'Survey the cache',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
  });
  await s.started('survey');
  await s.handIn('survey');
  await expect.poll(() => listedMoves(s), soon).not.toEqual([]);
  expect((await jobLine(s))!.block!.head).toContain('of 2 steps');
});

test('a wake says of each hand-in who it waits on, and the record keeps the words', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.started('bravo');
  await busy(s);
  await s.handIn('alpha', { blocked: { on: 'environment', cause: 'down', tried: 'ping' } });
  await s.handIn('bravo');
  await release(s);
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent bravo');
  const wake = s.wakes().join('\n');
  expect(wake).toMatch(/agent alpha [^\n]*waits on the orchestrator$/m);
  expect(wake).toMatch(/agent bravo [^\n]*waits on the orchestrator$/m);
  const kept = () =>
    s.db((open) =>
      open
        .prepare('SELECT text FROM main_context WHERE text IS NOT NULL')
        .all()
        .map((row) => (row as { text: string }).text)
        .join('\n'),
    );
  await expect.poll(kept, soon).toMatch(/agent alpha [^\n]*waits on the orchestrator$/m);
  expect(kept()).toMatch(/agent bravo [^\n]*waits on the orchestrator$/m);
});
