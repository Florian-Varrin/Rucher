import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, openCarnet } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { findOnce } from '../src/commands/find.ts';
import { sessionStart, stopHook } from '../src/commands/hook.ts';
import { makeCarnet, makeIo, SESSION, tempDirectory } from './helpers.ts';

function seeded() {
  const made = makeCarnet();
  made.carnet.sessions.name(SESSION, 'shop-cache', 'The cache layer');
  made.carnet.table.set(SESSION, { text: 'Choosing the eviction policy' });
  made.carnet.agents.start(SESSION, { name: 'ttl', task: 'Weigh the cache TTL', kind: 'plan' });
  made.carnet.agents.update(SESSION, 'ttl', { status: 'answer' });
  made.carnet.events.log(SESSION, { type: 'tested', note: 'cache warmup ok' });
  return made;
}

test('find shows each session with where it stands, its snippets and how to resume it', () => {
  const { carnet } = seeded();
  const io = makeIo();
  findOnce(carnet, io, { question: 'which session talked about the cache?' });
  const text = io.output.join('');
  expect(text).toContain('shop-cache  active · recent');
  expect(text).toContain('Main: 💬 Choosing the eviction policy');
  expect(text).toMatch(/Waiting on supervisor: ❓ \[pl\] ttl/);
  expect(text).toContain('Last: ');
  expect(text).toContain('«cache»');
  expect(text).toContain('→ rucher resume shop-cache');
});

test('find --json carries the same results for other clients', () => {
  const { carnet } = seeded();
  const io = makeIo();
  findOnce(carnet, io, { question: 'cache', json: true });
  const result = JSON.parse(io.output.join('')) as {
    sessions: { name: string; resume: string; recap: { waitingCount: number } }[];
  };
  expect(result.sessions[0]).toMatchObject({
    name: 'shop-cache',
    resume: 'rucher resume shop-cache',
    recap: { waitingCount: 1 },
  });
});

test('find says when nothing matches, and refuses an empty question', () => {
  const { carnet } = seeded();
  const io = makeIo();
  findOnce(carnet, io, { question: 'kubernetes' });
  expect(io.output.join('')).toBe('no session matches "kubernetes"\n');
  expect(() => findOnce(carnet, makeIo(), { question: '  ' })).toThrow('Nothing to search');
  const reindexed = makeIo();
  findOnce(carnet, reindexed, { reindex: true });
  expect(reindexed.output.join('')).toBe('reindexed 1 session\n');
});

test('the Stop hook indexes the turn from the transcript it is given', () => {
  const api = tempDirectory('repo-api-');
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const workspace = createWorkspace('shop', { env: home, repos: [api] });
  const env = { ...home, RUCHER_WS: 'shop' };
  const cwd = workspace.runDirectory;
  sessionStart(JSON.stringify({ session_id: SESSION, cwd, source: 'startup' }), makeIo({ env }));
  const transcript = join(tempDirectory('transcripts-'), 'conversation.jsonl');
  mkdirSync(join(transcript, '..'), { recursive: true });
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'user', message: { content: 'Shard the orders table' } })}\n`,
  );
  const io = makeIo({ env });
  stopHook(
    JSON.stringify({
      session_id: SESSION,
      cwd,
      hook_event_name: 'Stop',
      transcript_path: transcript,
    }),
    io,
  );
  expect(io.errors).toEqual([]);
  const carnet = openCarnet({ cwd, env });
  try {
    expect(carnet.search.find('shard').sessions.map((match) => match.session.id)).toEqual([
      SESSION,
    ]);
  } finally {
    carnet.close();
  }
});
