import { writeFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import { nothingLeft } from '../src/job-end.ts';
import { SESSION, withSession } from './helpers.ts';

function handedIn() {
  const { carnet, root } = withSession();
  const report = `${root}/look.md`;
  writeFileSync(report, 'Done.\n');
  const agent = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'research',
    mission: 'Look.',
  }).agent;
  carnet.agents.finish(SESSION, 'look', { reportPath: report, hasQuestions: false });
  const spent = () => nothingLeft(carnet, carnet.agents.require(SESSION, 'look'));
  return { carnet, agent, spent };
}

test('an agent that handed in and is asked nothing has nothing left', () => {
  expect(handedIn().spent()).toBe(true);
});

test('a message kept for it leaves something', () => {
  const { carnet, agent, spent } = handedIn();
  carnet.agents.keepMessage(agent.id, 'm1', { input: { id: 'm1', text: 'And the ttl?' } });
  expect(spent()).toBe(false);
});

test('a turn it waits to take up again leaves something', () => {
  const { carnet, agent, spent } = handedIn();
  carnet.agents.keepRoomEntry(agent.id, {});
  expect(spent()).toBe(false);
});

test('a review of it still running leaves something', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, {
    name: 'build',
    task: 't',
    kind: 'implement',
    isolatedSpace: `${root}/wt`,
  });
  writeFileSync(`${root}/build.md`, 'Done.\n');
  carnet.agents.finish(SESSION, 'build', {
    reportPath: `${root}/build.md`,
    hasQuestions: false,
    nothingToApply: true,
  });
  const spent = () => nothingLeft(carnet, carnet.agents.require(SESSION, 'build'));
  expect(spent()).toBe(true);
  carnet.agents.create(SESSION, {
    name: 'check',
    task: 't',
    kind: 'review',
    target: 'build',
    mission: 'Check.',
  });
  expect(spent()).toBe(false);
});
