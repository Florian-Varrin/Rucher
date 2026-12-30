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

test('a tool payload carries the caller effort and what an Agent call asks to run', () => {
  const parsed = claudeCodeHooks.parseToolPayload(
    JSON.stringify({
      session_id: 's',
      tool_name: 'Agent',
      effort: { level: 'high' },
      tool_input: { subagent_type: 'rucher:research', model: 'haiku', effort: 'low' },
    }),
  );
  expect(parsed).toMatchObject({ effort: 'high', launch_model: 'haiku', launch_effort: 'low' });
  const bare = claudeCodeHooks.parseToolPayload(
    JSON.stringify({ session_id: 's', tool_name: 'Read', effort: 'high', tool_input: {} }),
  );
  expect(bare).toMatchObject({ effort: undefined, launch_model: undefined });
});

test('a SessionStart payload carries the main model when Claude Code sends it', () => {
  const payload = { session_id: 's', source: 'startup' };
  expect(
    claudeCodeHooks.parseSessionPayload(JSON.stringify({ ...payload, model: 'claude-opus-4-5' }))
      .model,
  ).toBe('claude-opus-4-5');
  expect(claudeCodeHooks.parseSessionPayload(JSON.stringify(payload)).model).toBeUndefined();
});

test('a SessionStart payload names the subagent it fires in', () => {
  const payload = { session_id: 's', source: 'compact', agent_id: 'a1', agent_type: 'fork' };
  expect(claudeCodeHooks.parseSessionPayload(JSON.stringify(payload))).toMatchObject(payload);
});
