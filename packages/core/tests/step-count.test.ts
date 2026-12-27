import { expect, test } from 'vite-plus/test';
import { stepCount } from '../src/report.ts';

test.each([
  ['a table of steps', '| Step | Content |\n| --- | --- |\n| 1 | Cache |\n| 2 | Routes |'],
  ['a table with step ids', '| # | Content |\n| --- | --- |\n| S1 | Cache |\n| S2 | Routes |'],
  ['a table with lettered ids', '| | Content |\n| --- | --- |\n| F1 | Cache |\n| F7a | Routes |'],
  ['level 4 headings', '#### Step 1\n\nCache.\n\n#### Step 2\n\nRoutes.'],
  ['bold bullets', '- **Step 1** cache\n- **Step 2** routes'],
  ['bold lines', '**Step 1.** Cache.\n\n**Step 2.** Routes.'],
  ['bold step ids', '**S0a: harness**\n- tests\n\n**S1: worktrees**\n- config'],
  ['numbers with a parenthesis', '1) Cache\n2) Routes'],
  ['numbers beside one heading', '1. Cache\n2. Routes\n\n### Risks\n\n- one'],
  ['numbers under one heading', '### Work\n\n1. Cache\n2. Routes'],
])('counts the steps written as %s', (_shape, plan) => {
  expect(stepCount(plan)).toBe(2);
});

test.each([
  [
    'sections of something else',
    '### Files touched\n\n1. a.ts\n2. b.ts\n\n### Risks\n\n1. x\n2. y',
  ],
  ['fenced lines', 'Rename it.\n\n```md\n### One\n### Two\n1. a\n2. b\n```'],
  ['a table of measures', '| Thread | ms |\n| --- | --- |\n| 53 rows | 51 |\n| 302 rows | 165 |'],
  ['nothing to do', '`none: no change asked`\n\n### Why\n\n### Where'],
])('counts no steps from %s', (_shape, plan) => {
  expect(stepCount(plan)).toBeLessThan(2);
});

test('counts a block that cannot be read as several', () => {
  expect(stepCount('```yaml\nsteps:\n  - { id: s1, title: t\n  - { id: s2 }\n```')).toBe(2);
});
