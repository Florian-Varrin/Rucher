import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addJobSteps, updateJobStep } from '@rucher/carnet';
import type { LaunchBriefInput } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { TOOLS } from '../src/mcp/tools.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { PASTE_FILE_BYTES } from '../src/brief.ts';
import { SESSION, withSession } from './helpers.ts';

const MISSION = 'Find how to shard the cache.';
const ASKED = { why: 'The cache no longer fits one node.', done: 'Two options, costed.' };

test('a launch with only a mission keeps it as the goal and adds nothing', () => {
  const { carnet } = withSession();
  carnet.agents.create(SESSION, { name: 'cache', kind: 'research', mission: MISSION });
  const text = renderBrief(carnet.brief(SESSION, 'cache'));
  expect(text).toContain(`## Goal\n\n${MISSION}\n\n## Contract`);
  expect(text).not.toContain('## Why');
  expect(text).not.toContain('## Done when');
});

test('why, done and budget of a launch show in its brief and resources', () => {
  const { carnet } = withSession();
  carnet.agents.create(SESSION, {
    name: 'cache',
    kind: 'research',
    mission: MISSION,
    ...ASKED,
    budget: { tokens: '600k', timeout: '4h' },
  });
  const brief = carnet.brief(SESSION, 'cache');
  expect(renderBrief(brief)).toContain(
    `## Goal\n\n${MISSION}\n\n## Why\n\n${ASKED.why}\n\n## Done when\n\n${ASKED.done}\n`,
  );
  expect(carnet.agents.taskBrief(carnet.agents.require(SESSION, 'cache')).budget).toEqual({
    tokens: 600_000,
    timeout: 14_400,
  });
  expect(() =>
    carnet.agents.create(SESSION, {
      name: 'other',
      kind: 'research',
      mission: MISSION,
      budget: { tokens: 'lots' },
    }),
  ).toThrow('a number, or a count like 80k or 2M');
});

test('a launch proposal carries its brief to the agent', () => {
  const { carnet } = withSession();
  const proposal = carnet.launchProposals.propose(SESSION, {
    name: 'cache',
    task: 'Shard the cache',
    kind: 'research',
    mode: 'cold',
    mission: MISSION,
    ...ASKED,
  });
  carnet.agents.create(SESSION, { proposal: proposal.id });
  expect(carnet.brief(SESSION, 'cache')).toMatchObject({ mission: MISSION, ...ASKED });
});

test('a promotion keeps the reason, and done belongs to its goal', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, { name: 'ring', kind: 'plan', mission: MISSION, ...ASKED });
  const reportPath = join(root, 'ring.md');
  writeFileSync(reportPath, '## Plan\n\n1. hash ring\n');
  carnet.agents.finish(SESSION, 'ring', { reportPath, hasQuestions: false });
  const { agent } = carnet.agents.promoteWith(SESSION, 'ring', {
    kind: 'implement',
    fork: true,
    isolated: false,
  });
  const brief = carnet.brief(SESSION, agent.name);
  expect(brief.why).toBe(ASKED.why);
  expect(brief.done).toBeUndefined();
});

test('a new agent taking over gets the reason and the done it is given', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, {
    name: 'ring',
    kind: 'plan',
    cold: true,
    mission: MISSION,
    ...ASKED,
  });
  const reportPath = join(root, 'ring.md');
  writeFileSync(reportPath, '## Plan\n\n1. hash ring\n');
  carnet.agents.finish(SESSION, 'ring', { reportPath, hasQuestions: false });
  const { agent } = carnet.agents.promoteWith(SESSION, 'ring', {
    kind: 'implement',
    isolated: false,
    mission: 'Build the ring.',
    done: 'Tests pass.',
  });
  expect(carnet.brief(SESSION, agent.name)).toMatchObject({
    mission: 'Build the ring.',
    why: ASKED.why,
    done: 'Tests pass.',
  });
});

test('an agent of a plan step reads the step, with its documents', () => {
  const { carnet, root } = withSession();
  const page = join(root, 'mockup.html');
  writeFileSync(page, '<h1>Mockup</h1>\n');
  carnet.agents.create(SESSION, { name: 'redis', kind: 'research', mission: MISSION });
  const agent = carnet.agents.require(SESSION, 'redis');
  addJobSteps(carnet['ctx'], SESSION, agent.job!, [
    {
      id: 's1',
      title: 'Redis',
      kind: 'research',
      brief: {
        goal: 'One client.',
        ...ASKED,
        budget: { tokens: '2M' },
        refs: [page, 'dictation#2'],
      },
    },
  ]);
  updateJobStep(carnet['ctx'], SESSION, agent.job!, 's1', { status: 'running', agentId: agent.id });
  const text = renderBrief(carnet.brief(SESSION, 'redis'));
  expect(text).toContain(`## Goal\n\nOne client.\n\n${MISSION}\n\n## Why`);
  expect(text).toContain(`- mockup.html: ${page} · 16 B, pasted here\n\`\`\`\n<h1>Mockup</h1>\n`);
  expect(text).toContain('- dictation#2');
  expect(carnet.agents.taskBrief(agent).budget).toEqual({ tokens: 2_000_000 });
});

test('small files and chosen lines are pasted, big ones named, binaries refused', () => {
  const { carnet, root } = withSession();
  const big = join(root, 'big.txt');
  writeFileSync(big, `one\ntwo\nthree\n${'x'.repeat(PASTE_FILE_BYTES)}\n`);
  const whole = join(root, 'whole.md');
  writeFileSync(whole, `# Whole\n\n${'y'.repeat(PASTE_FILE_BYTES)}\n`);
  const fence = join(root, 'fence.md');
  writeFileSync(fence, '```ts\n```\n');
  carnet.agents.create(SESSION, {
    name: 'cache',
    kind: 'research',
    mission: MISSION,
    attachments: [
      { type: 'doc', path: big, lines: '2-3' },
      { type: 'doc', path: whole },
      { type: 'doc', path: fence },
    ],
  });
  const brief = carnet.brief(SESSION, 'cache');
  expect(brief.parts.map((part) => [part.title, part.text])).toEqual([
    ['big.txt', 'two\nthree'],
    ['Whole', undefined],
    ['Reference', '```ts\n```'],
  ]);
  expect(renderBrief(brief)).toContain('````\n```ts\n```\n````');

  const binary = join(root, 'image.png');
  writeFileSync(binary, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]));
  const latin = join(root, 'latin.csv');
  writeFileSync(latin, Buffer.from('caf\xe9\n', 'latin1'));
  for (const path of [binary, latin]) {
    expect(() => carnet.references.add(SESSION, path)).toThrow('is binary or in another encoding');
    expect(
      carnet.suggestLaunch(
        SESSION,
        { kind: 'research', attachments: [{ type: 'doc', path }] },
        { forkUnavailable: null },
      ).problems,
    ).toEqual([expect.stringContaining('UTF-8 text file')]);
  }
});

test('a document of the whole session is only named', () => {
  const { carnet, root } = withSession();
  const spec = join(root, 'spec.md');
  writeFileSync(spec, '# Spec\n');
  carnet.references.add(SESSION, spec);
  carnet.agents.create(SESSION, { name: 'cache', kind: 'research', mission: MISSION });
  expect(carnet.brief(SESSION, 'cache').parts[0]?.text).toBeUndefined();
});

test('the tools read a budget written as one string', () => {
  const { carnet } = withSession();
  const start = TOOLS.find((tool) => tool.name === 'agent_start')!;
  const run = (name: string, budget: string) => {
    const args = start.schema.parse({ name, task: 't', kind: 'research', budget });
    return start.run(carnet, SESSION, args, () => SESSION);
  };
  run('cache', '600k, 30m');
  expect(carnet.agents.taskBrief(carnet.agents.require(SESSION, 'cache')).budget).toEqual({
    tokens: 600_000,
    timeout: 1800,
  });
  expect(() => run('ring', '600k 2M')).toThrow('two values for tokens');
  for (const words of ['lots', '1.5h', '2h30m', '30min', '600 k, 2 h']) {
    expect(() => run('hash', words)).toThrow(
      "budget: write tokens, a time or both, like '600k, 2h'",
    );
  }
  run('bare', '600000');
  expect(carnet.agents.taskBrief(carnet.agents.require(SESSION, 'bare')).budget).toEqual({
    tokens: 600_000,
  });
});

function onStep(mission: string | undefined, cold: boolean, launched: LaunchBriefInput = {}) {
  const { carnet, root } = withSession();
  const page = join(root, 'notes.txt');
  writeFileSync(page, 'the notes\n');
  carnet.agents.create(SESSION, {
    name: 'redis',
    kind: 'plan',
    task: 't',
    cold,
    mission,
    ...launched,
  });
  const agent = carnet.agents.require(SESSION, 'redis');
  addJobSteps(carnet['ctx'], SESSION, agent.job!, [
    {
      id: 's1',
      title: 'Redis',
      kind: 'plan',
      brief: {
        goal: 'STEP GOAL',
        why: 'STEP WHY',
        done: 'STEP DONE',
        budget: { tokens: '2M' },
        refs: [page],
      },
    },
  ]);
  updateJobStep(carnet['ctx'], SESSION, agent.job!, 's1', { status: 'running', agentId: agent.id });
  const reportPath = join(root, 'redis.md');
  writeFileSync(reportPath, '## Plan\n\n1. client\n');
  carnet.agents.finish(SESSION, 'redis', { reportPath, hasQuestions: false });
  return carnet;
}

for (const mission of ['OWN', undefined]) {
  test(`a new agent keeps the plan step of the one it takes over, mission ${mission}`, () => {
    const carnet = onStep(mission, !!mission);
    const { agent } = carnet.agents.promoteWith(SESSION, 'redis', {
      kind: 'implement',
      cold: true,
      isolated: false,
    });
    expect(agent.name).not.toBe('redis');
    const brief = carnet.brief(SESSION, agent.name);
    expect(brief.mission).toBe(mission ? `STEP GOAL\n\n${mission}` : 'STEP GOAL');
    expect(brief.why).toBe('STEP WHY');
    expect(brief.done).toBeUndefined();
    expect(brief.parts.find((part) => part.title === 'notes.txt')?.text).toBe('the notes');
    expect(carnet.agents.taskBrief(carnet.agents.require(SESSION, agent.name)).budget).toEqual({
      tokens: 2_000_000,
    });
  });
}

test('a promotion that gives no reason leaves the one of the step, not of the launch', () => {
  const carnet = onStep(undefined, false, { why: 'LAUNCH WHY', budget: { tokens: '600k' } });
  carnet.agents.promoteWith(SESSION, 'redis', { kind: 'implement', fork: true, isolated: false });
  const brief = carnet.agents.taskBrief(carnet.agents.require(SESSION, 'redis'));
  expect(brief).toMatchObject({ why: 'STEP WHY', budget: { tokens: 2_000_000 } });
});

test('a promotion on a running step is heard over the step', () => {
  const carnet = onStep(undefined, false);
  carnet.agents.promoteWith(SESSION, 'redis', {
    kind: 'implement',
    fork: true,
    isolated: false,
    why: 'NEW WHY',
    done: 'NEW DONE',
  });
  const text = renderBrief(carnet.brief(SESSION, 'redis'));
  expect(text).toContain('Now, as implement: carry out your plan.');
  expect(text).toContain('### Former goal, as plan: already done\n\nSTEP GOAL');
  expect(text).toContain('Done when, then: STEP DONE');
  expect(text).toContain('## Why\n\nNEW WHY\n\n## Done when\n\nNEW DONE');
});

test('markdown in any encoding is taken, secrets and unreadable text go by path', () => {
  const { carnet, root } = withSession();
  const files: [string, Buffer | string][] = [
    ['wide.md', Buffer.from('\ufeff# wide\n', 'utf16le')],
    ['latin.md', Buffer.from('# caf\xe9\n', 'latin1')],
    ['.env', 'TOKEN=abc\n'],
    ['server.pem', 'KEY\n'],
    ['id_ed25519', 'KEY\n'],
    ['short.txt', 'a\nb\nc\n'],
  ];
  for (const [name, content] of files) writeFileSync(join(root, name), content);
  carnet.agents.create(SESSION, {
    name: 'cache',
    kind: 'research',
    mission: MISSION,
    attachments: files.map(([name]) => ({
      type: 'doc' as const,
      path: join(root, name),
      ...(name === 'short.txt' ? { lines: '50-60' } : {}),
    })),
  });
  const brief = carnet.brief(SESSION, 'cache');
  expect(brief.parts.map((part) => part.text)).toEqual(files.map(() => undefined));
  expect(renderBrief(brief)).toContain('lines 50-60 (the file has no such lines)');
});
