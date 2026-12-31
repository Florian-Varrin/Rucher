import { expect, test } from 'vite-plus/test';
import { serveHarnesses, type ServedHarness } from '../src/harnesses/served.ts';
import { checkPlan } from '../src/plan-check.ts';
import { SESSION, withSession } from './helpers.ts';

const served = (id: string, unusable?: string): ServedHarness => ({
  id,
  models: () => undefined,
  efforts: () => [],
  unusable: () => unusable,
  forks: false,
});

const fixes = (run: string) => {
  const content = `## Plan\n\n\`\`\`yaml\nsteps:\n  - { id: s1, kind: implement, title: t, brief: { goal: g, why: w, done: d }, run: ${run} }\n\`\`\`\n`;
  return checkPlan(withSession().carnet, SESSION, content, { models: [], efforts: () => [] })
    .problems!.map((problem) => problem.fix)
    .join('\n');
};

test('a refused run names the harnesses that can be used', () => {
  serveHarnesses([served('claude-code', 'no account'), served('grok-build')]);
  expect(fixes('{ harness: codex }')).toBe('write harness: grok-build');
  expect(fixes('soon')).toContain('write run: { harness: grok-build, model: <model>');

  serveHarnesses([served('claude-code')]);
  expect(fixes('{ harness: grok-build }')).toContain('write harness: claude-code in run');

  serveHarnesses([served('claude-code'), served('grok-build')]);
  expect(fixes('soon')).toContain('harness: <claude-code or grok-build>');
});
