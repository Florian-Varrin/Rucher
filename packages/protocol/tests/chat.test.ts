import { expect, test } from 'vite-plus/test';
import { parseChatInput } from '../src/index.ts';

const context = { agents: ['cache', 'api-v2'], kinds: ['research', 'plan', 'implement', 'review'] };

test('plain text and unknown mentions go to the main', () => {
  expect(parseChatInput('  where are we?  ', context)).toEqual({
    type: 'message',
    target: { to: 'main' },
    text: 'where are we?',
  });
  expect(parseChatInput('@nobody hello', context)).toEqual({
    type: 'message',
    target: { to: 'main' },
    text: '@nobody hello',
  });
});

test('mentions route to an agent or to every agent', () => {
  expect(parseChatInput('@api-v2 use the\nnew client', context)).toEqual({
    type: 'message',
    target: { to: 'agent', name: 'api-v2' },
    text: 'use the\nnew client',
  });
  expect(parseChatInput('@all stop', context)).toEqual({
    type: 'message',
    target: { to: 'all' },
    text: 'stop',
  });
});

test('/agent takes an optional kind, a name and the instructions', () => {
  expect(parseChatInput('/agent plan cache do x\n then y', context)).toEqual({
    type: 'agent',
    kind: 'plan',
    name: 'cache',
    instructions: 'do x\n then y',
  });
  expect(parseChatInput('/agent cache do x', context)).toEqual({
    type: 'agent',
    name: 'cache',
    instructions: 'do x',
  });
  expect(parseChatInput('/agent plan', context)).toEqual({
    type: 'incomplete',
    command: 'agent',
    missing: 'name',
    kind: 'plan',
  });
  expect(parseChatInput('/agent  ', context)).toEqual({
    type: 'incomplete',
    command: 'agent',
    missing: 'name',
  });
  expect(parseChatInput('/agent plan cache', context)).toEqual({
    type: 'incomplete',
    command: 'agent',
    missing: 'instructions',
    kind: 'plan',
    name: 'cache',
  });
});

test('other slash commands pass through for the harness to run', () => {
  expect(parseChatInput('/review the diff', context)).toEqual({
    type: 'command',
    name: 'review',
    args: 'the diff',
  });
  expect(parseChatInput('/rucher:status', context)).toEqual({
    type: 'command',
    name: 'rucher:status',
    args: '',
  });
});
