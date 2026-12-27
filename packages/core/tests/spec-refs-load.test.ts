import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { SESSION, tempDirectory } from './helpers.ts';

test('a plan check reads each index once, and no file its refs do not name', async () => {
  // The setup files have loaded core already: it is loaded again, over a counted read.
  vi.resetModules();
  const readFile = vi.fn<(path: string) => string>();
  vi.doMock('@rucher/system', async (original) => {
    const system = await original<typeof import('@rucher/system')>();
    readFile.mockImplementation(system.readFile);
    return { ...system, readFile };
  });
  const { checkPlan } = await import('../src/plan-check.ts');
  const { withSession } = await import('./helpers.ts');
  const { claudeCode } = await import('../../harness-claude-code/src/index.ts');
  const { registerInterface } = await import('../src/index.ts');
  registerInterface(claudeCode);
  const { carnet } = withSession();
  const folder = tempDirectory('spec-');
  const ids = ['cart', 'pay', 'ship'];
  for (const id of ids) writeFileSync(join(folder, `${id}.md`), `# ${id}\n`);
  const entries = ids.map(
    (id) => `  - path: ${id}.md\n    description: "${id}"\n    type: feature\n`,
  );
  writeFileSync(join(folder, 'rucher-index.yaml'), `version: 1\nentries:\n${entries.join('')}`);
  carnet.specs.add(SESSION, { path: folder });
  readFile.mockClear();

  const step = (id: string) =>
    `  - id: ${id}\n    title: t\n    kind: research\n    brief: { goal: g, why: w, done: d, refs: [cart, cart, basket] }`;
  const plan = `## Plan\n\n\`\`\`yaml\nsteps:\n${step('s1')}\n${step('s2')}\n\`\`\`\n`;
  expect(checkPlan(carnet, SESSION, plan).problems).toHaveLength(2);

  const read = readFile.mock.calls.map(([path]) => basename(String(path)));
  expect(read.filter((name) => name === 'rucher-index.yaml')).toHaveLength(1);
  expect(read).not.toContain('pay.md');
  expect(read).not.toContain('ship.md');
});
