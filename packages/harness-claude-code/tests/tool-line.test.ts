import { toolsFor } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { answersByText, describeTool, questionOf } from '../src/sdk/tool-line.ts';

const input = {
  questions: [
    {
      question: 'Which client?',
      header: 'Client',
      options: [{ label: 'ioredis', description: 'fast' }, { label: 'redis' }],
    },
    { question: 'Which flags?', options: [{ label: 'a' }, { label: 'b' }], multiSelect: true },
  ],
};

test('AskUserQuestion reads as plain questions, and nothing else does', () => {
  expect(questionOf(input)).toEqual({
    questions: [
      {
        text: 'Which client?',
        header: 'Client',
        options: [{ label: 'ioredis', description: 'fast' }, { label: 'redis' }],
        multiSelect: false,
      },
      {
        text: 'Which flags?',
        header: '',
        options: [{ label: 'a' }, { label: 'b' }],
        multiSelect: true,
      },
    ],
  });
  expect(questionOf({ command: 'ls' })).toBeNull();
  expect(questionOf({ questions: [] })).toBeNull();
});

test('answers by index come back by question text, a multi-select joined by commas', () => {
  expect(answersByText(input, { 0: 'ioredis', 1: ['a', 'b'], 7: 'ghost' })).toEqual({
    'Which client?': 'ioredis',
    'Which flags?': 'a, b',
  });
});

test('a line flattens layout only, never a space that is part of a command', () => {
  expect(describeTool('Bash', { command: ' rm a\u00a0b\n\tc\u3000d ' }).line).toBe(
    'runs `rm a\u00a0b c\u3000d`',
  );
});

test.each([
  ['Read', { file_path: '/r/cache.ts' }, 'read cache.ts', 'reading cache.ts', 'read {n} files'],
  ['Edit', { file_path: '/r/a.ts' }, 'edited a.ts', 'editing a.ts', 'edited {n} files'],
  ['MultiEdit', { file_path: '/r/a.ts' }, 'edited a.ts', 'editing a.ts', 'edited {n} files'],
  ['Write', { file_path: '/r/a.ts' }, 'wrote a.ts', 'writing a.ts', 'wrote {n} files'],
  [
    'NotebookEdit',
    { notebook_path: '/n.ipynb' },
    'edited n.ipynb',
    'editing n.ipynb',
    'edited {n} files',
  ],
  ['Read', {}, 'read a file', 'reading a file', 'read {n} files'],
  ['Bash', { command: 'ls' }, 'ran a command', 'running a command', 'ran {n} commands'],
  [
    'Bash',
    { command: 'vp dev', run_in_background: true },
    'started a background command',
    'starting a background command',
    'started {n} background commands',
  ],
  ['Grep', { pattern: 'x' }, 'searched the code', 'searching the code', 'searched the code'],
  ['Glob', { pattern: '*.ts' }, 'listed files', 'listing files', 'listed files'],
  [
    'WebFetch',
    { url: 'https://vite.dev/g' },
    'fetched vite.dev',
    'fetching vite.dev',
    'fetched {n} pages',
  ],
  ['WebFetch', { url: 'nope' }, 'fetched a page', 'fetching a page', 'fetched {n} pages'],
  ['WebSearch', { query: 'hls' }, 'searched the web', 'searching the web', 'searched the web'],
  ['AskUserQuestion', {}, 'asked a question', 'asking a question', 'asked {n} times'],
  [
    'mcp__rucher__agent_create',
    { name: 'look' },
    'launched look',
    'launching look',
    'launched {n} agents',
  ],
  [
    'mcp__plugin_rucher_carnet__agent_list',
    {},
    'listed the agents',
    'listing the agents',
    'listed the agents',
  ],
  [
    'mcp__rucher__agent_interrupt',
    {},
    'asked the running agents to stop',
    'asking the running agents to stop',
    'asked the running agents to stop',
  ],
  [
    'mcp__rucher__agent_interrupt',
    { name: 'look' },
    'asked look to stop',
    'asking look to stop',
    'asked {n} agents to stop',
  ],
  [
    'mcp__rucher__agent_compact',
    { name: 'look' },
    'asked to compact look',
    'asking to compact look',
    'asked to compact {n} agents',
  ],
  [
    'mcp__claude_ai_Claude_Docs__read',
    {},
    'used Claude Docs',
    'using Claude Docs',
    'used Claude Docs',
  ],
  ['ToolSearch', {}, 'used ToolSearch', 'using ToolSearch', 'used ToolSearch'],
])('%s %o says what it does', (name, args, done, doing, many) => {
  expect(describeTool(name, args).act).toMatchObject({ text: done, now: doing, many });
});

test('two calls on one file or one agent count once, commands and messages each time', () => {
  const key = (name: string, input: object) => describeTool(name, input).act.key;
  expect(key('Edit', { file_path: '/r/a.ts' })).toBe('/r/a.ts');
  expect(key('mcp__rucher__agent_report', { name: 'look' })).toBe('look');
  expect(key('Bash', { command: 'ls' })).toBeUndefined();
  expect(key('mcp__rucher__agent_modify', { name: 'look', text: 'go' })).toBeUndefined();
});

test('arguments are short: a path keeps its end, a Rucher call what tells it apart', () => {
  const path = `/r/${'deep/'.repeat(40)}cache.ts`;
  const { args } = describeTool('Read', { file_path: path });
  expect(args).toHaveLength(120);
  expect(args?.endsWith('/cache.ts')).toBe(true);
  const create = { name: 'nuxt-player', task: 'Plan it', kind: 'plan', fork: true };
  expect(describeTool('mcp__rucher__agent_create', create)).toMatchObject({
    line: 'uses mcp__rucher__agent_create',
    category: 'other',
    args: 'nuxt-player · plan · fork',
  });
});

test('every tool the server gives has its own wording', () => {
  for (const { name } of toolsFor('server')) {
    expect(describeTool(`mcp__rucher__${name}`, { name: 'look' }).act.text).not.toMatch(/^used /);
  }
});
