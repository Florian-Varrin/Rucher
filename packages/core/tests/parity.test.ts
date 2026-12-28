import { PARITY, TOOLS_WITHOUT_METHOD } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { toolsFor } from '../src/index.ts';
import { makeCarnet } from './helpers.ts';

test('each method action is a facade function, or a runner method the server tests check', () => {
  const { carnet } = makeCarnet();
  for (const [method, { action }] of Object.entries(PARITY)) {
    if (action === null || action.startsWith('runners.')) continue;
    const found = action
      .split('.')
      .reduce<unknown>((owner, key) => (owner as Record<string, unknown>)?.[key], carnet);
    expect(typeof found, `${method}: ${action}`).toBe('function');
  }
});

test('every method tool is offered to a server main, and every main tool has a method or a reason', () => {
  const offered = toolsFor('server').map((tool) => tool.name);
  const named = Object.values(PARITY).flatMap((entry) => (entry.tool ? [entry.tool] : []));
  for (const tool of named) expect(offered, tool).toContain(tool);
  const mainTools = toolsFor('server')
    .filter((tool) => tool.caller === 'main')
    .map((tool) => tool.name);
  for (const tool of mainTools) {
    expect(named.includes(tool) || tool in TOOLS_WITHOUT_METHOD, tool).toBe(true);
  }
  for (const tool of Object.keys(TOOLS_WITHOUT_METHOD)) expect(mainTools, tool).toContain(tool);
});

test("the server main's code-domain tools are agent_step, agent_apply and agent_commit", () => {
  const code = toolsFor('server')
    .filter((tool) => tool.caller === 'main' && tool.domain === 'code')
    .map((tool) => tool.name);
  expect(code).toEqual(['agent_step', 'agent_apply', 'agent_commit']);
});
