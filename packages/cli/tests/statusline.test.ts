import { createWorkspace, rulesVersion, statusLinePath } from '@rucher/core';
import { dirname } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { userPromptSubmit } from '../src/commands/hook.ts';
import { statusLine, statusLineDirectory } from '../src/commands/statusline.ts';
import { launchVersionEnv } from '../src/update-notice.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

function workspace() {
  const home = { RUCHER_HOME: tempDirectory('home-') };
  const workspace = createWorkspace('shop', { env: home, repos: [] });
  const env = {
    ...home,
    RUCHER_WS: 'shop',
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
    ...launchVersionEnv,
  };
  return { env, root: workspace.runDirectory };
}

test('a hook refreshes the line, and statusline prints it for the session on stdin', () => {
  const { env, root } = workspace();
  const io = makeIo({ env });
  userPromptSubmit(JSON.stringify({ session_id: SESSION, cwd: root, prompt: 'go' }), io);
  const out = makeIo({ env });
  expect(statusLine(JSON.stringify({ session_id: SESSION, cwd: root }), out)).toBe(0);
  expect(out.output.join('')).toBe('rucher · ⚙️ working\n');
});

test('statusline prints nothing for an unknown session or bad input', () => {
  const { env } = workspace();
  const io = makeIo({ env });
  expect(statusLine(JSON.stringify({ session_id: 'nope' }), io)).toBe(0);
  expect(statusLine('not json', io)).toBe(0);
  expect(statusLine(JSON.stringify({ session_id: '../etc/passwd' }), io)).toBe(0);
  expect(io.output.join('')).toBe('');
});

test('statusline --dir prints the folder of the line files', () => {
  const { env } = workspace();
  const io = makeIo({ env });
  statusLineDirectory(io);
  expect(io.output.join('')).toBe(`${dirname(statusLinePath(SESSION, env))}\n`);
});
