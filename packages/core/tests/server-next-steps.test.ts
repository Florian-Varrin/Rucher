import { NEXT_ACTIONS } from '@rucher/config';
import { expect, test } from 'vite-plus/test';

// What only a main that launches the harness's own subagents can do.
const INTERACTIVE_STEPS = /SendMessage|agent_start|\/rucher:start|Launch:|"Promoting an agent"/;

test('every next-action part that launches or messages an agent has a server wording without it', () => {
  for (const [action, parts] of Object.entries(NEXT_ACTIONS)) {
    for (const [name, text] of Object.entries(parts)) {
      if (name.endsWith('_server')) {
        expect(text, `${action}.${name}`).not.toMatch(INTERACTIVE_STEPS);
        expect(parts, `${action}.${name}`).toHaveProperty(name.slice(0, -'_server'.length));
      } else if (INTERACTIVE_STEPS.test(text)) {
        expect(parts, `${action}.${name}`).toHaveProperty(`${name}_server`);
      }
    }
  }
});

test('a Spawn goes through a proposal, a workflow step launches', () => {
  expect(NEXT_ACTIONS.spawn?.option_server).toContain('`launch_propose`');
  expect(NEXT_ACTIONS.spawn?.option_server).not.toContain('agent_create');
  expect(NEXT_ACTIONS.spawn?.workflow_server).toContain('`agent_create`');
});
