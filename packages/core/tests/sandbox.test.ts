import { sandboxesDirectory } from '@rucher/system';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { guardToolCall } from './guard-helpers.ts';
import { stepAgent } from '../src/index.ts';
import { injectReport } from '../src/kinds.ts';
import { SESSION, withSession } from './helpers.ts';

const scratchRoot = '/tmp/claude-1000';
const scratchRoots = [scratchRoot];
const sandbox = '/runs/shop/sandboxes/spike';

const bash = (command: string, cwd = '/runs/shop') =>
  guardToolCall({ kind: 'research', toolName: 'Bash', command, cwd, sandbox, scratchRoots });

test('a sandboxed agent writes files in its sandbox and the scratchpad only', () => {
  for (const kind of ['research', 'plan'] as const) {
    const write = (filePath: string) =>
      guardToolCall({ kind, toolName: 'Write', filePath, sandbox, scratchRoots });
    expect(write(`${sandbox}/spike.ts`)).toBeUndefined();
    expect(write(`${scratchRoot}/p/s/scratchpad/report.md`)).toBeUndefined();
    expect(write('/repo/src/a.ts')).toContain(
      `limits writes to the report in your scratchpad and the sandbox ${sandbox}`,
    );
  }
});

test('a sandboxed agent runs writing commands inside its sandbox', () => {
  for (const command of [
    `cd ${sandbox} && pnpm add @cursor/sdk`,
    `cd ${sandbox} && rm -rf node_modules && npm i`,
    `cd ${sandbox}/root-a && git init && git add . && git commit -m seed`,
    `echo hi > ${sandbox}/notes.txt`,
    `cd ${sandbox}; cp a.txt b.txt`,
    `cd ${sandbox} && git clone /repo r`,
    `cd ${sandbox} && cp -al /repo ./r`,
    `git -C ${sandbox}/r commit -m x`,
    'rm -rf node_modules',
    'git diff HEAD~1',
    `cd /repo | true; cd ${sandbox} && git commit -m x`,
    `(cd /repo && git log); cd ${sandbox} && git commit -m x`,
    `git -C ${sandbox}/r --no-pager commit -m x`,
    `cd ${sandbox} && git -c alias.ci=commit ci -m x`,
  ]) {
    expect(bash(command), command).toBeUndefined();
  }
  expect(bash('npm i', sandbox)).toBeUndefined();
  expect(bash('git stash', `${sandbox}/r`)).toBeUndefined();
});

test('a sandboxed agent commits and stashes only in its sandbox, and never pushes', () => {
  for (const command of [
    'git commit -m x',
    `cd ${sandbox} && git -C /repo commit -m x`,
    'git -C /repo stash',
    `cd /repo && git commit -m x`,
    `git -C ${sandbox} status && git commit -am x`,
    `cd ${sandbox} && git status; cd /repo && git commit -am x`,
    `git -C ${sandbox} -C ../.. commit -m x`,
    `cd ${sandbox} && (cd /repo && git commit -m x)`,
    `cd ${sandbox} && cd - && git commit -m x`,
    `cd $WORK && git commit -m x`,
    `cd ${sandbox} && GIT_DIR=/repo/.git git commit -m x`,
    `cd ${sandbox} && GIT_DIR=$X git commit -m x`,
    `cd ${sandbox} && export GIT_WORK_TREE=/repo; git commit -m x`,
    `cd ${sandbox} && git --git-dir=/repo/.git commit -m x`,
    `cd ${sandbox} && bash -c 'cd /repo && git commit -m x'`,
    `cd ${sandbox} && echo $(cd /repo && git stash)`,
  ]) {
    expect(bash(command), command).toContain(`only in its sandbox ${sandbox}`);
  }
  for (const command of [`cd ${sandbox} && git push origin main`, `git -C ${sandbox} push`]) {
    expect(bash(command), command).toContain('forbids git push');
  }
});

test('implement ignores a sandbox and keeps its worktree fence', () => {
  expect(
    guardToolCall({
      kind: 'implement',
      toolName: 'Write',
      filePath: `${sandbox}/a.ts`,
      isolatedSpace: '/wt/x',
      sandbox,
      scratchRoots,
    }),
  ).toContain('limits writes to its isolated space');
});

function startSandboxed(name: string, kind: 'research' | 'plan' = 'research') {
  const made = withSession();
  const root = sandboxesDirectory(made.carnet.requireWorkspace());
  const path = join(root, name);
  made.carnet.agents.start(SESSION, { name, task: 't', kind, sandbox: path });
  return { ...made, path };
}

test('agent_start creates an empty sandbox under the run directory and records it', () => {
  const { carnet, path } = startSandboxed('spike');
  expect(existsSync(path)).toBe(true);
  expect(carnet.agents.get(SESSION, 'spike')?.sandbox).toBe(path);
});

test('a relative sandbox resolves against the run directory', () => {
  const { carnet, root } = withSession();
  const agent = carnet.agents.start(SESSION, {
    name: 'spike',
    task: 't',
    kind: 'plan',
    sandbox: 'sandboxes/spike',
  });
  expect(agent.sandbox).toBe(join(root, 'sandboxes', 'spike'));
});

test('agent_start refuses a sandbox outside the sandboxes folder, taken or not empty', () => {
  const { carnet, root } = withSession();
  const sandboxes = sandboxesDirectory(carnet.requireWorkspace());
  const start =
    (name: string, path: string, kind: 'research' | 'implement' = 'research') =>
    () =>
      carnet.agents.start(SESSION, { name, task: 't', kind, sandbox: path });
  for (const path of [sandboxes, root, '/tmp/elsewhere', join(root, 'api'), '~/spike']) {
    expect(start('a', path), path).toThrow(expect.objectContaining({ code: 'INVALID_SANDBOX' }));
  }
  expect(start('a', join(sandboxes, 'x'), 'implement')).toThrow(
    expect.objectContaining({ code: 'INVALID_KIND' }),
  );
  mkdirSync(join(sandboxes, 'full'), { recursive: true });
  writeFileSync(join(sandboxes, 'full', 'f'), 'x');
  expect(start('a', join(sandboxes, 'full'))).toThrow(
    expect.objectContaining({ code: 'INVALID_SANDBOX' }),
  );
  carnet.agents.start(SESSION, {
    name: 'b',
    task: 't',
    kind: 'research',
    sandbox: join(sandboxes, 'shared'),
  });
  expect(start('c', join(sandboxes, 'shared'))).toThrow(/already the sandbox of b/);
  expect(existsSync(join(sandboxes, 'x'))).toBe(false);
});

test('closing a sandboxed agent removes its sandbox and frees the path', () => {
  const { carnet, path } = startSandboxed('spike');
  writeFileSync(join(path, 'f'), 'x');
  expect(stepAgent(carnet, SESSION, { name: 'spike', step: 'dropped', note: 'done' })).toBe(
    'spike dropped, closed, sandbox removed',
  );
  expect(existsSync(path)).toBe(false);
  expect(carnet.agents.get(SESSION, 'spike')?.sandbox).toBeNull();
  carnet.agents.start(SESSION, { name: 'again', task: 't', kind: 'research', sandbox: path });
  expect(existsSync(path)).toBe(true);
});

test('injecting a sandboxed research keeps its sandbox until it is closed', () => {
  const { carnet, path, root } = startSandboxed('spike');
  const report = join(root, 'spike.md');
  writeFileSync(report, '## For the main\n\nanswer\n');
  carnet.agents.finish(SESSION, 'spike', { reportPath: report, hasQuestions: false });
  expect(injectReport(carnet, SESSION, 'spike', {})).toBe('spike injected (1 lines)\nanswer');
  expect(existsSync(path)).toBe(true);
});

test('a research promoted to plan keeps its sandbox, and loses it once promoted to implement', () => {
  const { carnet, path } = startSandboxed('spike');
  carnet.agents.promote(SESSION, 'spike', { kind: 'plan' });
  expect(existsSync(path)).toBe(true);
  expect(carnet.agents.get(SESSION, 'spike')?.sandbox).toBe(path);
  expect(carnet.agents.promote(SESSION, 'spike', { kind: 'implement' }).sandboxRemoved).toBe(true);
  expect(existsSync(path)).toBe(false);
  expect(carnet.agents.get(SESSION, 'spike')?.sandbox).toBeNull();
});

test('dropping the session removes the sandboxes of the agents it closes', () => {
  const { carnet, path } = startSandboxed('spike');
  carnet.sessions.drop(SESSION);
  expect(existsSync(path)).toBe(false);
});

test('a stored sandbox outside the sandboxes folder is never removed', () => {
  const { carnet, root } = withSession();
  const outside = join(root, 'api');
  carnet.agents.start(SESSION, { name: 'spike', task: 't', kind: 'research' });
  carnet.db.prepare('UPDATE agents SET sandbox = ? WHERE name = ?').run(outside, 'spike');
  expect(carnet.agents.drop(SESSION, 'spike').sandboxRemoved).toBe(false);
  expect(existsSync(outside)).toBe(true);
});
