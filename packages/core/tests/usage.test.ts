import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, eventUsage, formatUsage, MEMORY_DB, openDatabase } from '../src/index.ts';
import {
  claudeCompactions,
  claudeSubagentTail,
  claudeLastContext,
  claudeTranscriptUsage,
} from '../../harness-claude-code/src/index.ts';
import { SESSION, tempDirectory, workspaceAt } from './helpers.ts';

function assistant(id: string, input: number, cacheRead: number, output: number): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      id,
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: 0,
        output_tokens: output,
      },
    },
  });
}

function transcript(lines: string[]): string {
  const path = join(tempDirectory(), 'agent.jsonl');
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
}

test('a transcript counts each message once, with the context it started and ended at', () => {
  const path = transcript([
    JSON.stringify({ type: 'user', message: { content: 'go' } }),
    assistant('m1', 10, 30_000, 200),
    assistant('m1', 10, 30_000, 200),
    'not json',
    assistant('m2', 5, 31_000, 100),
  ]);
  expect(claudeTranscriptUsage(path)).toEqual({
    turns: 2,
    input: 15,
    cacheRead: 61_000,
    cacheCreation: 0,
    output: 300,
    firstContext: 30_010,
    lastContext: 31_005,
  });
  expect(claudeLastContext(path)).toBe(31_005);
  expect(claudeTranscriptUsage(join(tempDirectory(), 'none.jsonl'))).toBeUndefined();
  expect(claudeTranscriptUsage(transcript(['{}']))).toBeUndefined();
});

test('a compaction since the last message gives the context, when it says its size', () => {
  const compacted = (compactMetadata?: object) =>
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata });
  const before = assistant('m1', 0, 180_000, 200);
  const sized = compacted({ trigger: 'auto', preTokens: 180_000, postTokens: 25_000 });
  expect(claudeLastContext(transcript([before, sized]))).toBe(25_000);
  expect(claudeLastContext(transcript([before, compacted()]))).toBeUndefined();
  expect(claudeLastContext(transcript([before, sized, assistant('m2', 0, 31_000, 9)]))).toBe(
    31_000,
  );
});

test('compactions are those of the agent itself, with what its boundary says', () => {
  const boundary = (uuid: string, agentId: string | undefined, compactMetadata?: object) =>
    JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid,
      agentId,
      compactMetadata,
    });
  const path = transcript([
    boundary('main', undefined),
    boundary('u1', 'a1', { trigger: 'manual', preTokens: 180_000, postTokens: 25_000 }),
    JSON.stringify({ type: 'user', message: { content: 'compact_boundary' } }),
    boundary('u2', 'a1'),
  ]);
  const expected = [
    { uuid: 'u1', trigger: 'manual', preTokens: 180_000, postTokens: 25_000 },
    { uuid: 'u2' },
  ];
  expect(claudeSubagentTail(path, 'a1').compactions).toEqual(expected);
  expect(claudeCompactions(path, 'a1')).toEqual(expected);
  expect(claudeCompactions(join(tempDirectory(), 'none.jsonl'), 'a1')).toEqual([]);
});

test('the stop of a paired agent records its token use on the finished event', () => {
  const root = tempDirectory();
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspaceAt(root, 'g', []));
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
  carnet.agents.pairSubagent(SESSION, 'host-cart', ['cart'], 'fork');
  carnet.agents.finish(SESSION, 'cart', { reportPath: '/r/cart.md', hasQuestions: false });
  const usage = claudeTranscriptUsage(transcript([assistant('m1', 10, 120_000, 2000)]));
  carnet.agents.stopSubagent(SESSION, 'host-cart', ['cart'], usage);
  const finished = carnet.events.read(SESSION).find((event) => event.type === 'finished');
  expect(finished && eventUsage(finished)).toEqual(usage);
  expect(formatUsage(usage!)).toBe('120k in · 2k out · starts at 120k · 1 turns');
});

test('messages without an id each count as a turn', () => {
  const line = JSON.stringify({
    type: 'assistant',
    message: { usage: { input_tokens: 1, output_tokens: 2 } },
  });
  expect(claudeTranscriptUsage(transcript([line, line]))?.turns).toBe(2);
});
