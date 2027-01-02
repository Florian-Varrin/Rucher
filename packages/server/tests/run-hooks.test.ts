import { type CarnetStore, createWorkspace, openCarnet } from '@rucher/core';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { hooks } from '../src/run.ts';
import type { MainChannel } from '../src/server.ts';

test('the stop hook never holds a main, whatever the store says', () => {
  const store = {
    forSession: () => {
      throw new Error('the store must not be read for a main');
    },
  } as unknown as CarnetStore;
  expect(hooks(store, {} as MainChannel).stop('s1', undefined)).toBeUndefined();
});

test('the stop hook never holds an agent in a thread turn', () => {
  const store = {
    forSession: () => {
      throw new Error('the store must not be read in a thread turn');
    },
  } as unknown as CarnetStore;
  const main = { inThread: () => true } as unknown as MainChannel;
  expect(hooks(store, main).stop('s1', 4)).toBeUndefined();
});

test('a compacted agent is told what to reread, the main keeps its digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-hooks-'));
  const env = { RUCHER_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude') };
  const cwd = createWorkspace('shop', { env, repos: [] }).runDirectory;
  const carnet = openCarnet({ cwd, env });
  carnet.sessions.upsertFromHook({ session_id: 's1', cwd, source: 'startup' });
  const plan = carnet.agents.start('s1', { name: 'map', task: 't', kind: 'plan' });
  const implement = carnet.agents.start('s1', { name: 'fix', task: 't', kind: 'implement' });
  const store = { forSession: () => carnet } as unknown as CarnetStore;
  let starting = false;
  const main = {
    context: () => undefined,
    compactingAtStart: () => starting,
  } as unknown as MainChannel;
  const agentHooks = hooks(store, main);
  const notes = join(cwd, 'notes', `map-${plan.id}.md`);

  expect(agentHooks.sessionStart('s1', 'compact', plan.id)).toContain(
    `You have no notes: start \`${notes}\``,
  );
  mkdirSync(dirname(notes), { recursive: true });
  writeFileSync(notes, 'finding\n');
  expect(agentHooks.sessionStart('s1', 'compact', plan.id)).toContain(
    `reread your notes in \`${notes}\``,
  );
  expect(agentHooks.sessionStart('s1', 'compact', implement.id)).toContain(
    'reread your brief with `agent_brief` (name `fix`) and your diff',
  );
  expect(agentHooks.sessionStart('s1', 'compact', implement.id + 1)).toBeUndefined();
  expect(agentHooks.sessionStart('s1', 'startup', plan.id)).toBeUndefined();
  starting = true;
  expect(agentHooks.sessionStart('s1', 'compact', plan.id)).toBeUndefined();
  const digest = agentHooks.sessionStart('s1', 'compact', undefined);
  expect(digest).toContain('Agents: 2 running');
  expect(digest).not.toContain('just compacted');
  carnet.close();
});

function compactedAgent(kind: 'research' | 'plan') {
  const root = mkdtempSync(join(tmpdir(), 'run-hooks-'));
  const env = { RUCHER_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude') };
  const cwd = createWorkspace('shop', { env, repos: [] }).runDirectory;
  const carnet = openCarnet({ cwd, env });
  carnet.sessions.upsertFromHook({ session_id: 's1', cwd, source: 'startup' });
  const { id } = carnet.agents.start('s1', { name: 'map', task: 't', kind });
  const store = { forSession: () => carnet } as unknown as CarnetStore;
  const main = { compactingAtStart: () => false } as unknown as MainChannel;
  const agentHooks = hooks(store, main);
  const notes = join(cwd, 'notes', `map-${id}.md`);
  mkdirSync(dirname(notes), { recursive: true });
  const reminder = () => agentHooks.sessionStart('s1', 'compact', id);
  return { carnet, notes, reminder };
}

test('a promoted read-only agent rereads its brief too', () => {
  const { carnet, notes, reminder } = compactedAgent('research');
  carnet.agents.promote('s1', 'map', { kind: 'plan' });
  expect(reminder()).toContain(
    `reread your brief with \`agent_brief\` (name \`map\`). You have no notes: start \`${notes}\``,
  );
  writeFileSync(notes, 'finding\n');
  expect(reminder()).toContain(
    `reread your brief with \`agent_brief\` (name \`map\`) and your notes in \`${notes}\``,
  );
  carnet.close();
});

test('a read-only agent with no usable notes path is told of no diff', () => {
  const { carnet, notes, reminder } = compactedAgent('research');
  symlinkSync('elsewhere', notes);
  expect(reminder()).toBe(
    'Your context was just compacted, so details may be missing. Before going on, reread your brief with `agent_brief` (name `map`), then recheck in the code any reference you can no longer vouch for.',
  );
  carnet.close();
});

test("an agent's compaction brief follows its type; a main gets none", () => {
  const root = mkdtempSync(join(tmpdir(), 'run-hooks-'));
  const env = { RUCHER_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude') };
  const cwd = createWorkspace('shop', { env, repos: [] }).runDirectory;
  const carnet = openCarnet({ cwd, env });
  carnet.sessions.upsertFromHook({ session_id: 's1', cwd, source: 'startup' });
  const plan = carnet.agents.start('s1', { name: 'map', task: 't', kind: 'plan' });
  const store = { forSession: () => carnet } as unknown as CarnetStore;
  const agentHooks = hooks(store, {} as MainChannel);
  expect(agentHooks.preCompact?.('s1', plan.id)).toContain("human's decisions");
  expect(agentHooks.preCompact?.('s1', undefined)).toBeUndefined();
  expect(agentHooks.preCompact?.('s1', plan.id + 1)).toBeUndefined();
  carnet.agents.promote('s1', 'map', { kind: 'implement' });
  expect(agentHooks.preCompact?.('s1', plan.id)).toContain('files you changed');
  carnet.close();
});

test('an agent being paused starts no new call, but may still hand in', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-hooks-'));
  const env = { RUCHER_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude') };
  const cwd = createWorkspace('shop', { env, repos: [] }).runDirectory;
  const carnet = openCarnet({ cwd, env });
  carnet.sessions.upsertFromHook({ session_id: 's1', cwd, source: 'startup' });
  const store = { forSession: () => carnet } as unknown as CarnetStore;
  const { id } = carnet.agents.start('s1', { name: 'map', task: 't', kind: 'research' });
  const main = { agentPausing: () => true } as unknown as MainChannel;
  const call = (tool: string) =>
    hooks(store, main).preToolUse({
      session: 's1',
      agent: id,
      tool,
      input: {},
      cwd,
      roots: [cwd],
      access: 'read-only',
      fenced: false,
    });
  expect(call('Bash')?.reason).toContain('pausing you');
  expect(call('mcp__rucher__agent_done')).toBeUndefined();
  carnet.close();
});
