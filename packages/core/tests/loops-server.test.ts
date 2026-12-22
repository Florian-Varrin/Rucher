import { rucherPaths } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { tempDirectory } from './helpers.ts';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });
}

function serverSession() {
  const root = tempDirectory('loops-server-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const config = rucherPaths(env).config;
  mkdirSync(join(config, 'kinds'), { recursive: true });
  mkdirSync(join(config, 'workflows'), { recursive: true });
  writeFileSync(
    join(config, 'kinds', 'verify.md'),
    '---\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nVerify.\n',
  );
  writeFileSync(
    join(config, 'workflows', 'gen.md'),
    '---\nname: gen\nsteps:\n  - kind: implement\n  - kind: verify\n    via: spawn\n    loop: { back: resume source, rounds: 2 }\n---\n',
  );
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, root };
}

test('a server sends the target its round back, and wakes the looper once the target is done', () => {
  const { carnet, session, root } = serverSession();
  const report = (name: string, body: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.create(session, {
    name: 'ring',
    task: 't',
    kind: 'gen',
    cold: true,
    mission: 'Build the ring.',
  });
  carnet.agents.finishWith(session, 'ring', { reportPath: report('ring', '## Done\n\n- x') });
  carnet.agents.create(session, { name: 'ring-two', task: 't', workflowRun: 1 });
  carnet.agents.finishWith(session, 'ring-two', {
    reportPath: report('two', '## For the main\n\nNo index.\n'),
  });

  const sent = carnet.agents.step(session, { name: 'ring-two', step: 'sent_back', note: 'Add it' });
  const ring = carnet.agents.require(session, 'ring');
  expect(sent.sentBack).toMatchObject({ target: 'ring', round: { used: 1, rounds: 2 } });
  expect(sent.effects).toEqual([
    { type: 'wake', agent: ring.id, message: expect.stringContaining('No index.') },
  ]);
  expect(sent.effects[0]).toMatchObject({ message: expect.stringContaining('Add it') });
  expect(ring.status).toBe('running');

  carnet.agents.finishWith(session, 'ring', { reportPath: report('ring', '## Done\n\n- y') });
  const back = carnet.agents.step(session, {
    name: 'ring-two',
    step: 'answered',
    next: 'running',
  });
  const looper = carnet.agents.require(session, 'ring-two');
  expect(back.effects).toEqual([
    { type: 'wake', agent: looper.id, message: expect.stringContaining('`ring` handed in') },
  ]);
});
