import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { Carnet, MEMORY_DB, openDatabase } from '../src/index.ts';
import { asksUser, gateTool, heldGestures, runHeld } from '../src/gestures.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const QUESTION = { text: 'Round how?', recommendation: 'half up' };
const ANSWER = { name: 'ttl', answers: [{ n: 1, answer: 'down' }] };

/** A planner that asks, and the review of its plan. */
function asking(gestures: Record<string, string> = {}) {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const env = testHome();
  const config = join(rucherPaths(env).config, 'config.json');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ autonomy: { gestures } }));
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { env });
  carnet.sessions.create({
    id: SESSION,
    kind: 'active',
    name: 'cart',
    cwd: root,
    interface: 'rucher',
  });
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  const handIn = (name: string, extra: object) => {
    const reportPath = join(root, `${name}.md`);
    writeFileSync(reportPath, `# ${name}\n\n## Plan\n\n1. Round.\n`);
    carnet.agents.finishWith(SESSION, name, { reportPath, ...extra });
  };
  carnet.agents.start(SESSION, { name: 'ttl', task: 't', kind: 'plan', job });
  handIn('ttl', { questions: [QUESTION] });
  carnet.agents.start(SESSION, {
    name: 'check',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'm',
    job,
  });
  carnet.db.exec("UPDATE agents SET target = 'ttl' WHERE name = 'check'");
  handIn('check', { findings: [{ severity: 'to_fix', text: 'No test' }] });
  const call = (name: string, args: Record<string, unknown>, woken = true) =>
    gateTool(
      carnet,
      SESSION,
      TOOLS.find((tool) => tool.name === name)!,
      args,
      undefined,
      woken,
    )?.waits;
  const passUp = () => {
    const { id } = carnet.agents.require(SESSION, 'ttl');
    carnet.passedUp.mark(SESSION, `question:${id}:1`, { by: 'orchestrator', why: 'kept' });
  };
  const doStep = (status: string) =>
    carnet.db
      .prepare(
        `INSERT INTO job_steps (job, id, position, definition, status, agent_id, preset_def, kind_def, updated_at)
         SELECT job, 's1', 0, '{"id":"s1","title":"ttl"}', ?, id, '{}', kind_def, 'now'
         FROM agents WHERE name = 'ttl'`,
      )
      .run(status);
  return { carnet, call, doStep, passUp };
}

const SENDS: [string, Record<string, unknown>][] = [
  ['agent_modify', { name: 'ttl', text: 'Round down' }],
  ['agent_step', { name: 'ttl', step: 'answered' }],
  ['agent_step', { name: 'ttl', step: 'answered', next: 'running' }],
  ['agent_step', { name: 'ttl', step: 'tested', next: 'running' }],
  ['agent_step', { name: 'check', step: 'sent_back' }],
  ['agent_promote', { name: 'ttl', kind: 'implement' }],
  ['agent_drop', { name: 'ttl' }],
  ['agent_step', { name: 'ttl', step: 'dropped' }],
  ['plan_save', { name: 'ttl', content: '## Plan', base: 1 }],
  ['review_decide', { name: 'check', decisions: [{ n: 1, decision: 'sent' }] }],
  ['review_decide', { name: 'check', decisions: [{ n: 1, decision: 'sent', agent: 'ttl' }] }],
];

test.each(SENDS)('a woken turn cannot go round an open question by %s %j', (name, args) => {
  // Other settings on auto do not settle a question.
  const auto = { triage: 'auto', launch: 'auto', plan: 'auto' };
  const act = () => ({ ...args });
  // Its own checks may refuse the step: either way, nothing runs.
  const outcome = (run: () => string | undefined) => {
    try {
      return run();
    } catch (error) {
      return `refused: ${(error as Error).message}`;
    }
  };
  expect(outcome(() => asking(auto).call(name, act()))).toMatch(/^(Waiting on the user|refused)/);
  expect(asking(auto).call(name, act(), false)).toBeUndefined();
  expect(asking({ ...auto, question: 'auto' }).call(name, act())).toBeUndefined();
  const step = asking(auto);
  step.doStep('handed-in');
  expect(step.call(name, act())).toBeUndefined();
});

test.each(SENDS)(
  'nor once the question of an approved step was passed up, by %s %j',
  (name, args) => {
    const t = asking({ triage: 'auto', launch: 'auto', plan: 'auto', question: 'auto' });
    t.doStep('handed-in');
    t.passUp();
    let held: string | undefined;
    try {
      held = t.call(name, { ...args });
    } catch (error) {
      held = `refused: ${(error as Error).message}`;
    }
    expect(held).toMatch(/^(Waiting on the user|refused)/);
  },
);

test('a question passed up, or left past its owner’s time, is answered by the user only', () => {
  const passed = asking();
  passed.doStep('handed-in');
  expect(passed.call('agent_answer', { ...ANSWER })).toBeUndefined();
  passed.passUp();
  expect(passed.call('agent_answer', { ...ANSWER })).toContain('is for the user');
  expect(passed.call('agent_answer', { ...ANSWER }, false)).toBeUndefined();

  const late = asking();
  late.doStep('handed-in');
  const past = new Date(Date.now() - 11 * 60_000).toISOString();
  late.carnet.db.prepare("UPDATE agents SET status_since = ? WHERE name = 'ttl'").run(past);
  expect(late.call('agent_answer', { ...ANSWER })).toContain('is for the user');
});

test('a question left behind by a send back holds nothing while its agent works', () => {
  const setting = { triage: 'auto', launch: 'auto' };
  const more = { name: 'ttl', text: 'And test it' };
  const longAgo = new Date(Date.now() - 11 * 60_000).toISOString();
  const age = (carnet: Carnet) =>
    carnet.db.prepare("UPDATE agents SET status_since = ? WHERE name = 'ttl'").run(longAgo);

  for (const passed of [false, true]) {
    const t = asking(setting);
    t.doStep('handed-in');
    if (passed) t.passUp();
    t.carnet.agents.modify(SESSION, 'ttl', 'Round down');
    age(t.carnet);
    expect(t.carnet.questions.list(SESSION, 'ttl', true)).toHaveLength(1);
    expect(t.call('agent_modify', { ...more })).toBeUndefined();
    const decisions = [{ n: 1, decision: 'sent' }];
    expect(t.call('review_decide', { name: 'check', decisions })).toBeUndefined();
  }

  // Handed in after long work, its turn not over: the owner's time only starts.
  const ending = asking(setting);
  ending.doStep('handed-in');
  ending.carnet.db.exec(
    "UPDATE agents SET status = 'running', pending_status = 'answer' WHERE name = 'ttl'",
  );
  age(ending.carnet);
  expect(ending.call('agent_answer', { ...ANSWER })).toBeUndefined();
  ending.passUp();
  expect(ending.call('agent_answer', { ...ANSWER })).toContain('is for the user');
});

test('a woken turn does not write over an answer of the user', () => {
  for (const by of ['human', 'relayed', 'relayed-orchestrator'] as const) {
    const t = asking();
    t.doStep('handed-in');
    t.carnet.questions.answer(SESSION, 'ttl', [{ n: 1, answer: 'half up' }], by);
    expect(t.call('agent_answer', { ...ANSWER })).toContain('the user answered it');
    expect(t.call('agent_answer', { ...ANSWER }, false)).toBeUndefined();
  }
  const own = asking();
  own.doStep('handed-in');
  own.carnet.questions.answer(SESSION, 'ttl', [{ n: 1, answer: 'half up' }], 'session');
  expect(own.call('agent_answer', { ...ANSWER })).toBeUndefined();
});

test.each([
  ['agent_step', { name: 'ttl', step: 'tested' }],
  ['agent_step', { name: 'ttl', step: 'later_after', after: 'check' }],
  ['agent_update', { name: 'ttl', status: 'running' }],
  ['agent_update', { name: 'ttl', status: 'answer', blocked_on: 'check' }],
] as const)('a woken turn cannot hide a question of the user by %s %j', (name, args) => {
  const t = asking();
  expect(() => t.call(name, { ...args })).toThrow('ttl has an open question for the user');
  expect(t.call(name, { ...args }, false)).toBeUndefined();
  t.doStep('handed-in');
  expect(() => t.call(name, { ...args })).not.toThrow();
});

test('findings sent earlier count, and a verify’s name the step they go back to', () => {
  const t = asking();
  t.carnet.findings.replace(SESSION, 'check', [
    { severity: 'to_fix', text: 'No test' },
    { severity: 'to_fix', text: 'No doc' },
  ]);
  const ignored = [{ n: 2, decision: 'ignored', reason: 'fine' }];
  expect(t.call('review_decide', { name: 'check', decisions: ignored })).toBeUndefined();
  t.carnet.db.exec("UPDATE review_findings SET decision = 'sent' WHERE n = 1");
  expect(t.call('review_decide', { name: 'check', decisions: ignored })).toContain('for the user');

  const step = asking();
  step.doStep('done');
  step.carnet.db.exec("UPDATE agents SET target = NULL WHERE name = 'check'");
  const decisions = [{ n: 1, decision: 'sent', agent: 's1' }];
  expect(step.call('review_decide', { name: 'check', decisions })).toContain('for the user');
});

test('triage that sends nothing to the agent keeps its rule', () => {
  const { call } = asking();
  const decisions = [{ n: 1, decision: 'ignored', reason: 'covered' }];
  expect(call('review_decide', { name: 'check', decisions })).toBeUndefined();
});

test('a settled step no longer covers the questions of its agent', () => {
  const t = asking();
  t.doStep('done');
  expect(t.call('agent_answer', { ...ANSWER })).toContain('no approved step covers the question');
  expect(asksUser(t.carnet, SESSION, t.carnet.agents.require(SESSION, 'ttl'))).toBe(true);
});

test('an answer names who gave it, and one the user agreed to is theirs', async () => {
  const by = (carnet: Carnet) => carnet.questions.list(SESSION, 'ttl')[0]!.answeredBy;
  const run = (carnet: Carnet, args: Record<string, unknown>) =>
    TOOLS.find(({ name }) => name === 'agent_answer')!.run(carnet, SESSION, args, () => SESSION);

  const own = asking();
  const said: Record<string, unknown> = { ...ANSWER };
  own.call('agent_answer', said, false);
  run(own.carnet, said);
  expect(by(own.carnet)).toBe('relayed');

  const covered = asking();
  covered.doStep('handed-in');
  const judged: Record<string, unknown> = { ...ANSWER, by: 'human' };
  covered.call('agent_answer', judged);
  run(covered.carnet, judged);
  expect(by(covered.carnet)).toBe('session');

  const held = asking();
  held.call('agent_answer', { ...ANSWER });
  await runHeld(held.carnet, SESSION, heldGestures(held.carnet, SESSION)[0]!, {
    wake: () => Promise.resolve(),
  } as never);
  expect(by(held.carnet)).toBe('human');
});
