import { expect, test } from 'vite-plus/test';
import { registerRucherQuestions, toolsFor } from '../src/index.ts';
import { nextSteps } from '../src/next-steps.ts';
import { SESSION, withSession } from './helpers.ts';

test('the next steps name the tool the session’s harness asks with', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'cache', { reportPath: 'c.md', hasQuestions: false });
  const steps = () => nextSteps(carnet, SESSION, carnet.agents.require(SESSION, 'cache'))!;
  expect(steps()).toContain('`AskUserQuestion`');
  carnet.db.prepare("UPDATE sessions SET harness = 'grok-build' WHERE id = ?").run(SESSION);
  registerRucherQuestions('grok-build');
  expect(steps()).toContain('`question_ask`');
  expect(steps()).not.toContain('AskUserQuestion');
});

test('the question tool is listed only when asked for', () => {
  const names = (asks: boolean) => toolsFor('server', { asks }).map((tool) => tool.name);
  expect(names(true)).toContain('question_ask');
  expect(names(false)).not.toContain('question_ask');
});
