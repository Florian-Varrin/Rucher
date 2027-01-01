import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSteps } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { type Carnet, assemblePrompt } from '../src/index.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { chooseStepRun } from '../src/step-run.ts';
import { SESSION, withSession } from './helpers.ts';

function preset(carnet: Carnet, name: string, frontmatter: string): void {
  const folder = join(rucherPaths(carnet.env).config, 'presets');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.md`), `---\nname: ${name}\n${frontmatter}\n---\n`);
}

function serverSession() {
  const made = withSession();
  made.carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
  return made;
}

const step = (fields: Record<string, unknown>) =>
  readSteps([{ id: 's1', title: 't', brief: { goal: 'g', why: 'w', done: 'd' }, ...fields }]);

test("without a level, an agent takes its kind's: 1 read-only, 2 else", () => {
  const { carnet, root } = withSession();
  const read = carnet.agents.create(SESSION, { name: 'a', task: 't', kind: 'research' });
  const write = carnet.agents.create(SESSION, {
    name: 'b',
    task: 't',
    kind: 'implement',
    isolated: join(root, 'copy'),
  });
  expect([read.agent.level, write.agent.level]).toEqual([1, 2]);
  expect([read.agent.ownLevel, write.agent.ownLevel]).toEqual([null, null]);
  expect(carnet.status.agent(write.agent).level).toBe(2);
});

test('the level of a launch is kept, and shown', () => {
  const { carnet } = withSession();
  const { agent } = carnet.agents.create(SESSION, {
    name: 'a',
    task: 't',
    kind: 'research',
    level: 3,
  });
  expect(carnet.agents.get(SESSION, 'a')!.level).toBe(3);
  expect(carnet.status.agent(agent).level).toBe(3);
});

test('a launch proposal carries its level to the agent, and a launch may change it', () => {
  const { carnet } = withSession();
  const launch = (name: string, level?: 4) => {
    const { proposal } = carnet.launchProposals.request(SESSION, { instruction: 'x' });
    carnet.launchProposals.prepare(SESSION, proposal.id, {
      name,
      task: 't',
      kind: 'research',
      level: 3,
    });
    return carnet.agents.create(SESSION, { proposal: proposal.id, level }).agent.level;
  };
  expect(launch('a')).toBe(3);
  expect(launch('b', 4)).toBe(4);
});

test("a preset's level is taken, under the launch's", () => {
  const { carnet } = serverSession();
  preset(carnet, 'bench', 'kind: research\nlevel: 4');
  const launch = (name: string, level?: 2) =>
    carnet.agents.create(SESSION, { name, preset: 'bench', mission: 'm', level }).agent.level;
  expect(launch('a')).toBe(4);
  expect(launch('b', 2)).toBe(2);
});

test('a preset with a wrong level is refused with its file and key', () => {
  const { carnet } = serverSession();
  preset(carnet, 'bench', 'kind: research\nlevel: 5');
  expect(() => carnet.agents.create(SESSION, { preset: 'bench', mission: 'm' })).toThrow(
    /bench\.md\): level: a level is 1, 2, 3 or 4/,
  );
});

test("a plan step's level comes before its preset's and its kind's", () => {
  const { carnet } = serverSession();
  preset(carnet, 'bench', 'kind: research\nlevel: 3');
  const level = (fields: Record<string, unknown>) =>
    chooseStepRun(carnet, SESSION, step(fields).steps[0]!).level;
  expect(level({ preset: 'bench', level: 4 })).toBe(4);
  expect(level({ preset: 'bench' })).toBe(3);
  expect(level({ kind: 'implement' })).toBe(2);
  expect(level({ kind: 'research' })).toBe(1);
});

test('a plan step with a wrong level is a problem of that field', () => {
  expect(step({ kind: 'research', level: '2' }).problems).toEqual([
    { step: 's1', field: 'level', message: 'a load is light, medium, heavy or very heavy' },
  ]);
});

test('a promotion keeps a level of its own only above the new kind', () => {
  const { carnet, root } = withSession();
  const promoted = (name: string, level: 1 | 4) => {
    carnet.agents.create(SESSION, { name, task: 't', kind: 'plan', level });
    carnet.agents.promoteWith(SESSION, name, {
      kind: 'implement',
      isolated: join(root, name),
    });
    return carnet.agents.get(SESSION, name)!.level;
  };
  expect(promoted('a', 1)).toBe(2);
  expect(promoted('b', 4)).toBe(4);
});

test('whoever plans or launches in a server session is told the levels', () => {
  const { carnet } = serverSession();
  carnet.agents.create(SESSION, { name: 'a', task: 't', kind: 'plan' });
  carnet.agents.create(SESSION, { name: 'b', task: 't', kind: 'research' });
  expect(renderBrief(carnet.brief(SESSION, 'a'))).toContain('## Loads');
  expect(renderBrief(carnet.brief(SESSION, 'b'))).not.toContain('## Loads');
  const session = carnet.sessions.require(SESSION);
  expect(assemblePrompt(null, session, carnet.env).text).toContain(
    '- light: reads and edits files.',
  );
});
