import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonlLocalAgentStore } from '@cursor/sdk';
import { expect, test } from 'vite-plus/test';
import { remembering } from '../src/store.ts';

const part = (blobId: string, text = blobId) => ({
  agentId: 'agent',
  blobId,
  data: new TextEncoder().encode(text),
});
const text = (data: Uint8Array | null) => data && new TextDecoder().decode(data);

test('a part of the conversation is read from the file once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grok-store-'));
  await new JsonlLocalAgentStore(root).checkpoints.create(part('old'));
  const { checkpoints } = remembering(new JsonlLocalAgentStore(root));
  expect(text(await checkpoints.get(part('none')))).toBeNull();
  expect(text(await checkpoints.get(part('old')))).toBe('old');
  await checkpoints.create(part('new'));
  const file = join(root, 'checkpoints.ndjson');
  const saved = readFileSync(file, 'utf8');
  writeFileSync(file, '');
  const read = (await checkpoints.get(part('old')))!;
  expect(text(read)).toBe('old');
  // What a reader does to its copy stays its own.
  read.fill(0);
  expect(text(await checkpoints.get(part('old')))).toBe('old');
  expect(text(await checkpoints.get(part('new')))).toBe('new');

  writeFileSync(file, saved);
  await checkpoints.update(part('new', 'changed'));
  expect(text(await checkpoints.get(part('new')))).toBe('changed');
  expect(text(await new JsonlLocalAgentStore(root).checkpoints.get(part('new')))).toBe('changed');
  await checkpoints.delete({ filter: { agentIds: ['agent'] } });
  expect(await checkpoints.get(part('old'))).toBeNull();
});
