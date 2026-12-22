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
