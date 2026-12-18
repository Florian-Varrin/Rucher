import { PARITY, TOOLS_WITHOUT_METHOD } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { toolsFor } from '../src/index.ts';
import { makeCarnet } from './helpers.ts';

// Server tools that the step running agents from the server adds; this list only shrinks.
const PENDING_TOOLS = [
  'agent_create',
  'agent_modify',
  'agent_report',
  'agent_promote',
  'agent_inject',
];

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
  for (const tool of named) {
    if (PENDING_TOOLS.includes(tool)) expect(offered, tool).not.toContain(tool);
    else expect(offered, tool).toContain(tool);
  }
  const mainTools = toolsFor('server')
    .filter((tool) => tool.caller === 'main')
    .map((tool) => tool.name);
  for (const tool of mainTools) {
    expect(named.includes(tool) || tool in TOOLS_WITHOUT_METHOD, tool).toBe(true);
  }
  for (const tool of Object.keys(TOOLS_WITHOUT_METHOD)) expect(mainTools, tool).toContain(tool);
});
