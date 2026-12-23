import { expect, test } from 'vite-plus/test';
import type { AgentView } from '@rucher/carnet';
import { agentDoing, RUN_TAG_PATTERN, runLongTag, runTag } from '../src/index.ts';

test('a run tag drops what nobody knows and shortens the harness and the model', () => {
  expect(runTag({})).toBeNull();
  expect(runTag({ harness: null, model: null, effort: null })).toBeNull();
  expect(runTag({ harness: 'claude-code' })).toBe('cc');
  expect(runTag({ harness: 'claude-code', effort: 'high' })).toBe('cc·high');
  expect(
    runTag({ harness: 'claude-code', model: 'claude-sonnet-4-6-20260101', effort: 'max' }),
  ).toBe('cc·sonnet-4-6·max');
  expect(
    runTag({ harness: 'claude-code', context: 'cold', model: 'sonnet', effort: 'medium' }),
  ).toBe('cc·cold·sonnet·medium');
  expect(runTag({ harness: 'claude-code', context: null, model: 'sonnet' })).toBe('cc·sonnet');
  expect(runTag({ harness: 'grok-build', model: 'grok-4' })).toBe('gb·grok-4');
  expect(runTag({ model: 'opus[1m]' })).toBe('opus[1m]');
});

test('the run tag pattern finds a tag that starts with a harness', () => {
  expect(RUN_TAG_PATTERN.exec('x cc·opus·high y')?.[0]).toBe('cc·opus·high');
  expect(RUN_TAG_PATTERN.exec('x cc·fork·opus·high y')?.[0]).toBe('cc·fork·opus·high');
  expect(RUN_TAG_PATTERN.exec('x gb y')?.[0]).toBe('gb');
});

test('the long tag writes the harness in full and the model without its version', () => {
  expect(runLongTag({})).toBeNull();
  expect(
    runLongTag({
      harness: 'claude-code',
      context: 'fork',
      model: 'claude-opus-5-6[1m]',
      effort: 'medium',
    }),
  ).toBe('claude·fork·opus·medium');
  expect(runLongTag({ harness: 'claude-code', model: 'claude-3-5-sonnet-20241022' })).toBe(
    'claude·sonnet',
  );
  expect(runLongTag({ harness: 'grok-build', model: 'grok-4' })).toBe('grok·grok');
});

const agent = (over: Partial<AgentView>): AgentView =>
  ({ status: 'review', action: 'read', detail: {}, kind: 'free', ...over }) as AgentView;

test('an agent says in a few words what it does or waits for', () => {
  expect(agentDoing(agent({ status: 'running', kind: 'plan' }))).toBe('planning');
  expect(agentDoing(agent({ status: 'running' }))).toBe('working');
  expect(agentDoing(agent({ action: 'validate', detail: { questions: 2 } }))).toBe('2 questions');
  expect(agentDoing(agent({ action: 'validate' }))).toBe('plan');
  const findings = { pending: 1, blocking: 1, deferred: 0 };
  expect(agentDoing(agent({ action: 'triage', detail: { findings } }))).toBe('1 finding');
  expect(agentDoing(agent({ blocked: true, blockedOn: 'api-schema' }))).toBe('→ api-schema');
});
