import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  openWorkspaceCarnet,
  pendingList,
  prepareServerNew,
  statusLinePath,
  writeStatusLine,
} from '@rucher/core';
import { gateTool } from '../../core/src/gestures.ts';
import { TOOLS } from '../../core/src/mcp/tools.ts';
import { startReadySteps } from '../../core/src/scheduler.ts';
import { takeServerLock } from '@rucher/system';
import { readFileSync } from 'node:fs';
import { renderStatusView } from '../src/commands/status.ts';
import { makeIo, tempDirectory } from './helpers.ts';

test('what waits with no agent row is listed by its title, as the app counts it', () => {
  const root = tempDirectory();
  const env = { RUCHER_HOME: `${root}/rucher`, CLAUDE_CONFIG_DIR: `${root}/claude` };
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [] }), { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;
  const step = (id: string, deps: string[] = []) => ({
    id,
    title: id,
    kind: 'research',
    deps,
    brief: { goal: 'g', why: 'w', done: 'd' },
  });
  carnet.jobs.start(session, {
    title: 'Export',
    steps: [step('s1'), step('s2', ['s1'])],
    handover: { words: 'do it', source: 'message' },
  });
  startReadySteps(carnet, session, { harness: 'claude-code' });
  carnet.agents.drop(session, 's1');
  carnet.agents.start(session, { name: 'spare', task: 't', kind: 'research' });
  const drop = TOOLS.find((tool) => tool.name === 'agent_drop')!;
  gateTool(carnet, session, drop, { name: 'spare' }, undefined, true);

  const listed = () => {
    const { entries, items } = pendingList(carnet, session, []);
    return entries.map((entry) => items.find((item) => item.id === entry.items[0])!.title);
  };
  const io = makeIo({ env, columns: 200 });
  const lock = takeServerLock(env) as { release: () => void };
  const titles = listed();
  expect(titles).toHaveLength(2);
  const text = renderStatusView(carnet, io, { session });
  expect(text).toContain(
    `Waiting on you\n${titles.map((title, index) => `  ${index + 1}. ${title}`).join('\n')}\n`,
  );
  writeStatusLine(carnet, session, { env });
  expect(readFileSync(statusLinePath(session, env), 'utf8')).toContain(
    `next: 🚧 ${titles[0]} · 🚧2`,
  );

  // With no server running.
  lock.release();
  expect(renderStatusView(carnet, io, { session })).toContain(`  1. ${titles[0]}\n`);
});
