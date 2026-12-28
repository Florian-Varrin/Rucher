import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, rulesVersion } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { postToolUse, sessionStart, userPromptSubmit } from '../src/commands/hook.ts';
import {
  hookDebugPath,
  hookDebugRows,
  readHookDebug,
  renderHookDebug,
  runHookCommand,
} from '../src/hook-debug.ts';
import { launchVersionEnv } from '../src/update-notice.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

function session(debug: boolean) {
  const api = tempDirectory('repo-api-');
  mkdirSync(join(api, 'src'), { recursive: true });
  const home = { RUCHER_HOME: tempDirectory('home-') };
  const workspace = createWorkspace('shop', { env: home, repos: [api] });
  const env = {
    ...home,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
    ...launchVersionEnv,
    ...(debug ? { RUCHER_HOOK_DEBUG: '1' } : {}),
  };
  return { root: workspace.runDirectory, api, env };
}

test('with RUCHER_HOOK_DEBUG=1 each hook call logs what it injected, even nothing', () => {
  const { root, env } = session(true);
  const base = { session_id: SESSION, cwd: root };
  const run = (hook: string, handler: typeof sessionStart, payload: object) => {
    const io = makeIo({ env });
    runHookCommand(hook, handler, JSON.stringify({ ...base, ...payload }), io);
    return io.output.join('');
  };
  run('session-start', sessionStart, { source: 'startup' });
  run('user-prompt-submit', userPromptSubmit, { prompt: 'go' });
  const resumed = run('session-start', sessionStart, { source: 'resume' });

  const entries = readHookDebug(env);
  expect(entries.map((entry) => entry.hook)).toEqual([
    'session-start',
    'user-prompt-submit',
    'session-start',
  ]);
  const context = (JSON.parse(resumed) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
  expect(entries[2]!.injected).toBe(context);
  expect(entries[2]!.bytes).toBe(Buffer.byteLength(context));
  expect(entries[2]!.tokens).toBe(Math.ceil(entries[2]!.bytes / 4));
  expect(entries[1]).toMatchObject({ session: SESSION, injected: '', bytes: 0, tokens: 0 });

  const rows = hookDebugRows(entries);
  expect(rows[0]).toMatchObject({ hook: 'session-start', calls: 2, injecting: 1 });
  expect(renderHookDebug(rows)).toMatch(/^hook +calls +injecting +bytes +~tokens\n/);
  expect(renderHookDebug(rows)).toMatch(/\ntotal +3 +1 /);
});

test('without RUCHER_HOOK_DEBUG the hooks log nothing', () => {
  const { root, api, env } = session(false);
  const io = makeIo({ env });
  const payload = {
    session_id: SESSION,
    cwd: root,
    tool_name: 'Read',
    tool_input: { file_path: join(api, 'src', 'a.ts') },
  };
  runHookCommand('post-tool-use', postToolUse, JSON.stringify(payload), io);
  expect(existsSync(hookDebugPath(env))).toBe(false);
});
