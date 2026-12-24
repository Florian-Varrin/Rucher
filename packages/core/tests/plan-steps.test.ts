import { expect, test } from 'vite-plus/test';
import { planSteps } from '../src/plan-steps.ts';

const block = (yaml: string) => `## Plan\n\n\`\`\`yaml\n${yaml}\n\`\`\`\n`;

test('a plan without a steps block has neither steps nor problems', () => {
  expect(planSteps('## Plan\n\n1. Add the client.\n')).toEqual({});
  expect(planSteps(block('entries: []'))).toEqual({});
});

test('an unreadable or refused block gives problems and no steps', () => {
  expect(planSteps(block('steps: [')).problems).toMatchObject([{ step: null, field: 'steps' }]);
  expect(planSteps(block('steps: soon'))).toEqual({
    problems: [{ step: null, field: 'steps', message: 'is not a list' }],
  });
  expect(planSteps(block('steps:\n  - { id: s1, title: A, kind: implement }'))).toEqual({
    problems: [{ step: 's1', field: 'brief', message: 'is required' }],
  });
});
