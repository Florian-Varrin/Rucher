import { createWorkspace, openCarnet, rulesVersion } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import {
  postToolUse,
  preToolUse,
  sessionEnd,
  sessionStart,
  stopHook,
  userPromptSubmit,
} from '../src/commands/hook.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

function started() {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  const root = workspace.runDirectory;
  const env = {
    ...home,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
  };
  const send = (hook: (stdin: string, io: ReturnType<typeof makeIo>) => number, extra = {}) => {
    const io = makeIo({ env });
    expect(hook(JSON.stringify({ session_id: SESSION, cwd: root, ...extra }), io)).toBe(0);
    return io;
  };
  const turn = () => {
    const carnet = openCarnet({ cwd: root, env });
    try {
      return carnet.turn.get(SESSION);
    } finally {
      carnet.close();
    }
  };
  send(sessionStart, { source: 'startup' });
  return { send, turn };
}

test('a prompt starts the main turn and Stop ends it', () => {
  const { send, turn } = started();
  expect(turn()).toBeNull();
  send(userPromptSubmit, { prompt: 'fix it' });
  expect(turn()).toBe('working');
  const stop = send(stopHook, { hook_event_name: 'Stop' });
  expect([...stop.output, ...stop.errors]).toEqual([]);
  expect(turn()).toBeNull();
});

test('StopFailure leaves a failed mark that the next prompt, tool call or Stop clears', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'work' });
  send(stopHook, { hook_event_name: 'StopFailure' });
  expect(turn()).toBe('failed');
  send(userPromptSubmit, { prompt: 'again' });
  expect(turn()).toBe('working');
  send(stopHook, { hook_event_name: 'StopFailure' });
  send(postToolUse, { tool_name: 'Bash', tool_input: { command: 'ls' } });
  expect(turn()).toBe('working');
  send(stopHook, { hook_event_name: 'StopFailure' });
  send(stopHook, { hook_event_name: 'Stop' });
  expect(turn()).toBeNull();
});

test("a main tool call starts the turn, a subagent's does not", () => {
  const { send, turn } = started();
  send(postToolUse, { tool_name: 'Bash', agent_id: 'sub-1', tool_input: { command: 'ls' } });
  expect(turn()).toBeNull();
  send(postToolUse, { tool_name: 'Bash', tool_input: { command: 'ls' } });
  expect(turn()).toBe('working');
});

test('AskUserQuestion makes the turn wait, its answer makes it work again', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'ask me' });
  send(preToolUse, { tool_name: 'AskUserQuestion', agent_id: 'sub-1' });
  expect(turn()).toBe('working');
  const asked = send(preToolUse, { tool_name: 'AskUserQuestion' });
  expect([...asked.output, ...asked.errors]).toEqual([]);
  expect(turn()).toBe('waiting');
  send(postToolUse, { tool_name: 'AskUserQuestion' });
  expect(turn()).toBe('working');
});

test('SessionEnd ends the turn, and a new start resets one left over, but not a compaction', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'work' });
  send(sessionStart, { source: 'compact' });
  expect(turn()).toBe('working');
  send(sessionStart, { source: 'resume' });
  expect(turn()).toBeNull();
  send(userPromptSubmit, { prompt: 'work' });
  send(sessionEnd, { reason: 'exit' });
  expect(turn()).toBeNull();
});
