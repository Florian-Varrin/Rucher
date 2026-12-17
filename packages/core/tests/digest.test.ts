import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  type Discussion,
  handleSessionStart,
  rulesVersion,
  sessionDigest,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function plan(carnet: Carnet, root: string, name: string) {
  carnet.agents.start(SESSION, { name, task: 't', kind: 'plan' });
  const report = join(root, `${name}.md`);
  writeFileSync(report, '# p\n\n## Plan\n\n1. x\n');
  carnet.agents.finishWith(SESSION, name, {
    reportPath: report,
    questions: [
      { text: 'Where?', recommendation: 'Redis' },
      { text: 'How long?', recommendation: '1 h' },
    ],
  });
}

function seed(carnet: Carnet, root: string) {
  carnet.table.set(SESSION, { text: 'Reviewing the theme' });
  plan(carnet, root, 'cache');
  plan(carnet, root, 'queue');
  carnet.agents.start(SESSION, { name: 'theme-vue', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'theme-css', task: 't', kind: 'implement' });
  carnet.agents.update(SESSION, 'theme-css', { status: 'running', blockedOn: 'theme-vue' });
  const agent = carnet.agents.require(SESSION, 'queue');
  carnet.discussions.open(agent.id, 'question', [2]);
}

function start(carnet: Carnet, root: string, source: string) {
  const env = {
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(carnet.requireWorkspace(), {}),
  };
  return handleSessionStart(carnet, { session_id: SESSION, cwd: root, source }, env);
}

test('compact and clear put the session state before the memory; resume keeps its one line', () => {
  const { carnet, root } = withSession();
  seed(carnet, root);
  carnet.notes.add({ kind: 'decision', text: 'auth stays cookie based', session: SESSION });
  for (const source of ['compact', 'clear']) {
    const [digest, memory] = start(carnet, root, source).contextParts;
    expect(digest).toMatch(/^Rucher session .+, current state:\nMain: Reviewing the theme\n/);
    expect(digest).toContain('Waiting on you\n');
    expect(digest).toMatch(/\n {2}.+ cache +validate · 2 questions/);
    expect(digest).toMatch(/\n {2}.+ queue +validate · 2 questions/);
    expect(digest).toMatch(
      /Open discussions\n {2}💬 Q 2\/2 of queue under discussion since \d\d:\d\d/,
    );
    expect(digest).toContain('Agents: 1 running, 1 blocked');
    expect(memory).toContain('auth stays cookie based');
  }
  const resumed = start(carnet, root, 'resume');
  expect(resumed.contextParts[0]).toMatch(/resumed: .*session_resume_info\.$/);
  expect(resumed.contextParts.join('\n')).not.toContain('current state:');
});

test('an empty session gets no state part', () => {
  const { carnet, root } = withSession();
  expect(carnet.status.digest(carnet.sessions.require(SESSION))).toBeUndefined();
  expect(start(carnet, root, 'compact').additionalContext).toBeUndefined();
});

test('the digest keeps under its ceiling and says how many lines it left out', () => {
  const { carnet, root } = withSession();
  for (let index = 0; index < 40; index++) plan(carnet, root, `cache-${index}`);
  const session = carnet.sessions.require(SESSION);
  const view = carnet.status.session(session);
  const discussions: Discussion[] = Array.from({ length: 40 }, (_, index) => ({
    id: index,
    agentId: 1,
    agent: `cache-${index}`,
    item: 'question',
    n: 1,
    total: 2,
    openedAt: '2026-10-31T15:42:00.000Z',
  }));
  const digest = sessionDigest(view, discussions) ?? '';
  expect(digest.length).toBeLessThanOrEqual(2000);
  expect(digest).toMatch(/\n {2}and \d+ more\nOpen discussions\n/);
  expect(digest).toMatch(/\n {2}and \d+ more$/);
  const waitingShown = digest.split('Open discussions')[0]!.match(/cache-\d+/g)!.length;
  const discussionsShown = digest.split('Open discussions')[1]!.match(/cache-\d+/g)!.length;
  expect(Math.abs(waitingShown - discussionsShown)).toBeLessThanOrEqual(1);
  expect(carnet.status.digest(session)!.length).toBeLessThanOrEqual(2000);
  expect(sessionDigest(view, discussions, 120)!.length).toBeLessThanOrEqual(120);
});
