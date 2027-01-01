import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { nextOptions } from '../src/next-options.ts';
import { nextSteps } from '../src/next-steps.ts';
import { SESSION, withSession } from './helpers.ts';

const HOST = { forkUnavailable: null };

function setup() {
  const { carnet } = withSession();
  const start = (name: string, kind = 'implement') =>
    carnet.agents.start(SESSION, { name, task: 't', kind });
  const finish = (name: string) =>
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  const options = (name: string) =>
    nextOptions(carnet, SESSION, carnet.agents.require(SESSION, name));
  const next = (name: string, pick: Parameters<typeof carnet.agents.next>[2], text?: string) =>
    carnet.agents.next(SESSION, name, pick, text, HOST);
  return { carnet, start, finish, options, next };
}

test('a waiting implement offers apply, close and Later, with a Later after each running agent', () => {
  const { start, finish, options } = setup();
  start('first');
  start('busy');
  finish('first');
  const offered = options('first');
  expect(offered.map((item) => item.type)).toEqual(
    expect.arrayContaining(['apply', 'close', 'later', 'later-after']),
  );
  expect(offered.filter((item) => item.recommended)).toHaveLength(1);
  expect(offered[0]!.recommended).toBe(true);
  expect(offered.find((item) => item.type === 'later-after')).toMatchObject({
    after: 'busy',
    label: 'Later, after busy',
  });
  expect(options('busy')).toEqual([]);
});

test('a blocked agent offers resume, which sets it running again', () => {
  const { carnet, start, options, next } = setup();
  start('stuck');
  carnet.agents.update(SESSION, 'stuck', { status: 'blocked' });
  expect(options('stuck').map((item) => item.type)).toEqual(['resume', 'close', 'later']);
  const result = next('stuck', { type: 'resume' });
  expect(result.done).toBe('stuck resumes.');
  expect(carnet.agents.get(SESSION, 'stuck')?.status).toBe('running');
});

test('a tested agent offers a commit, which asks the main, and Not yet', () => {
  const { carnet, start, finish, options, next } = setup();
  start('tested');
  finish('tested');
  carnet.agents.update(SESSION, 'tested', { status: 'test' });
  const offered = options('tested');
  expect(offered.map((item) => item.label)).toEqual(['Commit', 'Not yet']);
  expect(next('tested', { type: 'commit' }).toMain).toBe('tested is tested: commit it.');
  expect(carnet.agents.get(SESSION, 'tested')?.status).toBe('test');
});

test('an option that is not offered is refused, Later puts the agent off, close drops it', () => {
  const { carnet, start, finish, next } = setup();
  start('cart');
  finish('cart');
  expect(() => next('cart', { type: 'resume' })).toThrow(/not one of the options/);
  expect(() => next('cart', { type: 'promote', kind: 'nope' })).toThrow(/not one of the options/);
  next('cart', { type: 'later' });
  expect(carnet.agents.get(SESSION, 'cart')?.later).toBe('plain');
  expect(next('cart', { type: 'close' }).done).toMatch(/^cart closed/);
  expect(carnet.agents.get(SESSION, 'cart')?.status).toBe('closed');
});

test('open questions lead with answering them, which opens the questions and changes nothing', () => {
  const { carnet, start, finish, options, next } = setup();
  start('asks');
  carnet.questions.add(SESSION, 'asks', [
    { text: 'Which store?', recommendation: 'Redis', alternatives: [] },
  ]);
  finish('asks');
  expect(options('asks')[0]).toMatchObject({ type: 'answer', recommended: true });
  expect(next('asks', { type: 'answer' })).toMatchObject({ open: 'questions', effects: [] });
});

test("the main's options text offers a Later after each running agent", () => {
  const { carnet, start, finish } = setup();
  start('first');
  start('busy');
  finish('first');
  const text = nextSteps(carnet, SESSION, carnet.agents.require(SESSION, 'first'));
  expect(text).toContain('**Later, after busy:**');
});

test("the main's options text and the supervisor's options offer the same actions", () => {
  const { carnet, start, finish, options } = setup();
  // Left out: apply, which the main's text asks in the gesture itself, and a plan's promotions,
  // which its text words apart.
  const marks: Record<string, string> = {
    close: '**Close',
    later: '**Later:**',
    'later-after': '**Later, after busy:**',
    inject: '**Inject',
    promote: ' next:**',
  };
  start('busy');
  for (const [index, kind] of ['implement', 'research'].entries()) {
    const name = ['alpha', 'beta', 'gamma'][index]!;
    start(name, kind);
    finish(name);
    const agent = carnet.agents.require(SESSION, name);
    const text = nextSteps(carnet, SESSION, agent) ?? '';
    for (const { type } of options(agent.name)) {
      const mark = marks[type];
      if (mark) expect(text, `${kind}: ${type}`).toContain(mark);
    }
  }
});

test("the main's options text and the supervisor's options offer the same loop actions", () => {
  const { carnet, options } = setup();
  const config = rucherPaths(carnet.env).config;
  mkdirSync(join(config, 'kinds'), { recursive: true });
  writeFileSync(
    join(config, 'kinds', 'verify.md'),
    '---\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nVerify.\n',
  );
  const report = join(carnet.env.RUCHER_HOME!, 'loop-report.md');
  writeFileSync(report, '## For the main\n\nNo index.\n');
  carnet.agents.create(SESSION, {
    name: 'ring',
    task: 't',
    kind: 'implement',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
    cold: true,
    mission: 'm',
    isolated: false,
  });
  carnet.agents.finishWith(SESSION, 'ring', { reportPath: report });
  carnet.agents.create(SESSION, {
    name: 'ring-two',
    task: 't',
    kind: 'verify',
    job: 1,
  });
  carnet.agents.finishWith(SESSION, 'ring-two', { reportPath: report });
  const text = (name: string) =>
    nextSteps(carnet, SESSION, carnet.agents.require(SESSION, name)) ?? '';
  expect(options('ring-two').map((item) => item.type)).toContain('send-back');
  expect(text('ring-two')).toContain('**Send back to ring:**');
  carnet.agents.step(SESSION, { name: 'ring-two', step: 'sent_back' });
  carnet.agents.finishWith(SESSION, 'ring', { reportPath: report });
  expect(options('ring')[0]).toMatchObject({ type: 'back', target: 'ring-two' });
  expect(text('ring')).toContain('**Back to ring-two');
});

test('a review spawned outside a run targets the finished agent', () => {
  const { carnet, options, next } = setup();
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolatedSpace: '/run/shop/wt/cart',
  });
  carnet.agents.finish(SESSION, 'cart', { reportPath: 'r.md', hasQuestions: false });
  expect(options('cart')).toContainEqual(
    expect.objectContaining({ type: 'spawn', kind: 'review' }),
  );
  const { proposal } = next('cart', { type: 'spawn', kind: 'review' });
  const made = carnet.launchProposals.require(SESSION, proposal!);
  expect(made).toMatchObject({ status: 'ready', problem: null, fields: { target: 'cart' } });
  const { agent } = carnet.agents.create(SESSION, { proposal: made.id, name: made.fields!.name });
  expect(agent).toMatchObject({ kind: 'review', target: 'cart' });
});

test('a spawn proposal leaves the run empty when run.allowed asks for a pick', () => {
  const { carnet, next } = setup();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ run: { default: 'claude-code/opus', allowed: ['claude-code/sonnet'] } }),
  );
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolatedSpace: '/run/shop/wt/cart',
  });
  carnet.agents.finish(SESSION, 'cart', { reportPath: 'r.md', hasQuestions: false });
  const { proposal } = next('cart', { type: 'spawn', kind: 'review' });
  const made = carnet.launchProposals.require(SESSION, proposal!);
  expect(made.fields?.harness).toBeUndefined();
  expect(made.fields?.model).toBeUndefined();
  expect(made.problem).toMatch(/Pick a run/);
});
