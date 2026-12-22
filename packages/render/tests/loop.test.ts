import { expect, test } from 'vite-plus/test';
import { loopAgainMessage, loopBackMessage, loopRule } from '../src/index.ts';

test('a round sent back carries the looper deliverable and what the supervisor adds', () => {
  const message = loopBackMessage({
    looper: 'ring-two',
    kind: 'verify',
    round: 1,
    rounds: 2,
    reportPath: '/r/ring-two.md',
    forMain: 'No index.',
    answers: ['1. Which db? sqlite'],
    text: 'Add tests too',
  });
  expect(message).toContain('ring-two (verify) sends your work back, round 1 of 2.');
  expect(message).toContain('Its report: /r/ring-two.md');
  expect(message).toContain('For the main:\nNo index.');
  expect(message).toContain('Answers:\n1. Which db? sqlite');
  expect(message).toContain('The supervisor adds:\nAdd tests too');
  expect(message).not.toContain('Plan:');
});

test('the looper is told which agent handed in and how to ask for another round', () => {
  expect(loopAgainMessage({ kind: 'verify', target: 'ring', round: 2, findings: false })).toContain(
    '`ring` handed in the work you sent back in round 2',
  );
  expect(loopAgainMessage({ kind: 'review', target: 'ring', round: 2, findings: true })).toContain(
    'review what changed since your findings',
  );
  expect(loopRule('ring')).toContain('recommend `resume source`');
});
