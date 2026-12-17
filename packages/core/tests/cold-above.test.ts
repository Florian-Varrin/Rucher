import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet } from '../src/index.ts';
import { createAgentText } from '../src/kinds.ts';
import { claudeProjectFolder } from '../../harness-claude-code/src/index.ts';
import { SESSION, tempDirectory } from './helpers.ts';

function mainContextLine(contextTokens: number): string | undefined {
  const root = tempDirectory('cold-above-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    HOME: join(root, 'home'),
  };
  const workspace = createWorkspace('shop', { env, repos: [] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  const project = claudeProjectFolder(workspace.runDirectory, env);
  mkdirSync(project, { recursive: true });
  const usage = { input_tokens: 0, cache_read_input_tokens: contextTokens, output_tokens: 1 };
  writeFileSync(
    join(project, `${SESSION}.jsonl`),
    `${JSON.stringify({ type: 'assistant', message: { id: 'm1', usage } })}\n`,
  );
  const text = createAgentText(
    carnet,
    SESSION,
    carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'research' }),
  );
  carnet.close();
  return text.split('\n').find((line) => line.startsWith('Main context:'));
}

test('a fork suggests cold only above the 180k default of context.coldAbove', () => {
  expect(mainContextLine(142_000)).toBe('Main context: 142k');
  expect(mainContextLine(190_000)).toBe(
    'Main context: 190k, above context.coldAbove (180k): suggest --cold to the human',
  );
});
