import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ConversationCache } from '../src/sdk/conversation.ts';
import { type HistoryRecord, transcriptRecord } from '../src/sdk/history.ts';

function line(value: Record<string, unknown>): string {
  return `${JSON.stringify(value)}\n`;
}

function message(type: 'user' | 'assistant', uuid: string, parentUuid: string | null) {
  return line({ type, uuid, parentUuid, message: { content: uuid } });
}

function boundary(uuid: string, logicalParentUuid: string) {
  return line({
    type: 'system',
    subtype: 'compact_boundary',
    uuid,
    parentUuid: null,
    logicalParentUuid,
  });
}

function summary(uuid: string, parentUuid: string) {
  return line({
    type: 'user',
    uuid,
    parentUuid,
    isCompactSummary: true,
    message: { content: 's' },
  });
}

const records = (...uuids: string[]): HistoryRecord[] =>
  uuids.map((uuid) => transcriptRecord({ type: 'user', uuid, message: { content: uuid } })!);

// What the SDK reader returns: the user and assistant records after the last boundary.
function sdkTail(path: string): HistoryRecord[] {
  const rows = readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((text) => JSON.parse(text) as Record<string, unknown>);
  const last = rows.findLastIndex((row) => row.subtype === 'compact_boundary');
  return rows
    .slice(last + 1)
    .flatMap((row) => transcriptRecord(row) ?? [])
    .filter((record) => record.type !== 'system');
}

test('entries run across the compactions, and the older part is read again only after a new one', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rucher-conv-')), 't.jsonl');
  writeFileSync(
    path,
    message('user', 'u1', null) +
      message('assistant', 'a1', 'u1') +
      boundary('b1', 'a1') +
      summary('s1', 'b1') +
      message('user', 'u2', 's1') +
      message('assistant', 'a2', 'u2') +
      boundary('b2', 'a2') +
      summary('s2', 'b2') +
      message('user', 'u3', 's2'),
  );
  const cache = new ConversationCache();
  let reads = 0;
  const sdk = () => {
    reads++;
    return Promise.resolve(sdkTail(path));
  };
  const first = await cache.entries(path, sdk);
  expect(first.map((entry) => entry.text)).toEqual([
    'u1',
    'a1',
    'Chat context summarized',
    'u2',
    'a2',
    'Chat context summarized',
    'u3',
  ]);
  expect(reads).toBe(1);

  expect(await cache.entries(path, sdk)).toBe(first);
  expect(reads).toBe(1);

  appendFileSync(path, message('assistant', 'a3', 'u3'));
  const grown = await cache.entries(path, sdk);
  expect(reads).toBe(2);
  expect(grown.map((entry) => entry.id).slice(-2)).toEqual(['u3', 'a3']);
  expect(grown.slice(0, 5)).toEqual(first.slice(0, 5));
});

test('without a transcript file the entries come from the SDK alone', async () => {
  const entries = await new ConversationCache().entries(undefined, () =>
    Promise.resolve(records('u1', 'u2')),
  );
  expect(entries.map((entry) => entry.id)).toEqual(['u1', 'u2']);
});

test('a thinking duration comes from the transcript, and preserved messages are not listed twice', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rucher-conv-')), 't.jsonl');
  writeFileSync(
    path,
    message('user', 'u1', null) +
      message('assistant', 'a1', 'u1') +
      boundary('b1', 'a1') +
      line({
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'b1',
        thinkingDurationMs: 1012,
        message: { id: 'msg_1', content: [{ type: 'thinking', thinking: 'hm' }] },
      }),
  );
  // The SDK reader returns the preserved a1 again, and no duration or parent link.
  const sdk = () =>
    Promise.resolve([
      transcriptRecord({ type: 'assistant', uuid: 'a1', message: { content: 'a1' } })!,
      transcriptRecord({
        type: 'assistant',
        uuid: 'a2',
        message: { id: 'msg_1', content: [{ type: 'thinking', thinking: 'hm' }] },
      })!,
    ]);
  const entries = await new ConversationCache().entries(path, sdk);
  expect(entries.map((entry) => entry.id)).toEqual(['u1', 'a1', 'a2']);
  expect(entries[2]).toMatchObject({ ref: 'msg_1', reasoning: 'hm', reasoningMs: 1012 });
});
