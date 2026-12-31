import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { registerConversationFiles } from '../src/index.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

test('a purge takes each conversation from the harness that holds it', () => {
  const folder = tempDirectory('rucher-conversations-');
  registerConversationFiles('grok-build', {
    transcriptFiles: ({ id }) => [join(folder, `${id}.jsonl`)],
  });
  const { carnet } = withSession();
  const spike = carnet.agents.start(SESSION, { name: 'spike', kind: 'research', task: 'spike' });
  carnet.db
    .prepare("UPDATE agents SET harness = 'grok-build', harness_ref = 'talk' WHERE id = ?")
    .run(spike.id);
  const conversation = join(folder, 'talk.jsonl');
  writeFileSync(conversation, '');

  expect(carnet.sessions.purgeTranscripts(SESSION)).toContain(conversation);
  expect(existsSync(conversation)).toBe(false);
});
