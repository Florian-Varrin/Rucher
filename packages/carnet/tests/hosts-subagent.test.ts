import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { claudeCodeHooks } from '../src/index.ts';
import { SESSION, tempDirectory } from './helpers.ts';

function payload(extra: Record<string, unknown>) {
  return JSON.stringify({ session_id: SESSION, agent_id: 'id-a', ...extra });
}

test('the own background task description names the subagent', () => {
  const parsed = claudeCodeHooks.parseSubagentPayload(
    payload({
      background_tasks: [
        { id: 'id-b', description: 'bravo' },
        { id: 'id-a', description: 'alpha' },
      ],
    }),
  );
  expect(claudeCodeHooks.subagentNames(parsed)).toEqual(['alpha']);
});

test('metadata and prompt in the subagent transcript name it when the payload does not', () => {
  const directory = tempDirectory();
  mkdirSync(directory, { recursive: true });
  const transcript = join(directory, 'agent-id-a.jsonl');
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'user', message: { content: 'You are fork `shop-auth`. Do it.' } })}\n`,
  );
  const parsed = claudeCodeHooks.parseSubagentPayload(
    payload({ agent_transcript_path: transcript }),
  );
  expect(claudeCodeHooks.subagentNames(parsed)).toEqual(['shop-auth']);
  writeFileSync(join(directory, 'agent-id-a.meta.json'), JSON.stringify({ description: 'Audit' }));
  expect(claudeCodeHooks.subagentNames(parsed)).toEqual(['Audit', 'shop-auth']);
});

test('no name source gives no names', () => {
  expect(claudeCodeHooks.subagentNames(claudeCodeHooks.parseSubagentPayload(payload({})))).toEqual(
    [],
  );
});

test('the prompt names the agent with either pairing phrase', () => {
  const directory = tempDirectory();
  mkdirSync(directory, { recursive: true });
  const transcript = join(directory, 'agent-id-b.jsonl');
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'user', message: { content: 'You are agent `scout`. Look.' } })}\n`,
  );
  const parsed = claudeCodeHooks.parseSubagentPayload(
    payload({ agent_transcript_path: transcript }),
  );
  expect(claudeCodeHooks.subagentNames(parsed)).toEqual(['scout']);
});

test('before its stop, a subagent is named by the metadata beside the main transcript', () => {
  const directory = tempDirectory();
  const subagents = join(directory, SESSION, 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, 'agent-id-a.meta.json'), JSON.stringify({ description: 'alpha' }));
  writeFileSync(
    join(subagents, 'agent-id-a.jsonl'),
    `${JSON.stringify({ type: 'fork-context-ref', agentId: 'id-a' })}\n`,
  );
  const parsed = claudeCodeHooks.parseSubagentPayload(
    payload({ transcript_path: join(directory, `${SESSION}.jsonl`) }),
  );
  expect(claudeCodeHooks.subagentNames(parsed)).toEqual(['alpha']);
});
