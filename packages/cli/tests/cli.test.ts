import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { tempDirectory } from './helpers.ts';

const bin = join(import.meta.dirname, '..', 'dist', 'cli.mjs');
// Each spawn of the binary costs a Node start, which CI runners make far slower than a laptop.
const binaryTest = test.skipIf(!existsSync(bin));
const slow = { timeout: 30_000 };

// The test may itself run inside a rucher session, whose variables would pick its workspace.
function withoutRucher(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('RUCHER_')));
}

binaryTest('built binary runs help, ws create, hook and status', slow, () => {
  const api = tempDirectory('repo-api-');
  mkdirSync(join(api, 'src'), { recursive: true });
  const env = {
    ...withoutRucher(process.env),
    RUCHER_HOME: tempDirectory('home-'),
    NO_COLOR: '1',
    CLAUDE_PID: '77',
  };
  const run = (args: string[], input?: string) =>
    execFileSync('node', [bin, ...args], { cwd: api, env, input, encoding: 'utf8' });

  expect(run(['--help'])).toContain('status');
  expect(run(['ws', 'create', 'demo', '--repos', api])).toContain('demo created');
  expect(run(['ws', 'show', '--ws', 'demo'])).toContain(api);
  expect(run(['ws', 'path', '--ws', 'demo'])).toContain(join('workspaces', 'demo'));
  expect(run(['ws', 'path', '--run', '--ws', 'demo'])).toContain(join('workspaces', 'demo'));
  expect(run(['ws', 'path', '--def', '--ws', 'demo'])).toContain(
    join('config', 'workspaces', 'demo'),
  );
  const runDirectory = run(['ws', 'path', '--ws', 'demo']).trimEnd();
  run(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: runDirectory }));
  const status = run(['status', '--ws', 'demo']);
  expect(status).toContain('Waiting on you\n  nothing');
  expect(run(['log', '--ws', 'demo'])).toBe('no events yet\n');
  expect(run(['complete', 'zsh'])).toContain('#compdef rucher');
  expect(run(['complete', '--', 'sessions', 'move', 's1', '--to', ''])).toContain('demo');
  expect(run(['complete', '--', 'resume', '--ws', 'demo', ''])).toContain('s1');
  expect(run(['complete', '--', 'resume', '--ws=demo', ''])).toContain('s1');
});

binaryTest('without a terminal, a command outside a workspace fails and names --ws', slow, () => {
  const env = { ...withoutRucher(process.env), RUCHER_HOME: tempDirectory('home-'), NO_COLOR: '1' };
  const api = tempDirectory('repo-api-');
  spawnSync('node', [bin, 'ws', 'create', 'demo', '--repos', api], { env, encoding: 'utf8' });
  for (const cwd of [tempDirectory('outside-'), api]) {
    const result = spawnSync('node', [bin, 'sessions', 'list'], { cwd, env, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('No Rucher workspace here: pass --ws <name>');
  }
});

binaryTest('--ws before a subcommand reaches it', slow, () => {
  const env = {
    ...withoutRucher(process.env),
    RUCHER_HOME: tempDirectory('home-'),
    NO_COLOR: '1',
    CLAUDE_PID: '77',
  };
  const run = (args: string[], cwd: string, input?: string) =>
    spawnSync('node', [bin, ...args], { cwd, env, input, encoding: 'utf8' });
  const outside = tempDirectory('outside-');
  run(['ws', 'create', 'aa'], outside);
  run(['ws', 'create', 'bb'], outside);
  const inside = (name: string) => run(['ws', 'path', '--ws', name], outside).stdout.trimEnd();
  const started = (name: string, id: string) => {
    const payload = JSON.stringify({ session_id: id, cwd: inside(name) });
    run(['hook', 'session-start'], inside(name), payload);
    run(['hook', 'session-end'], inside(name), payload);
  };
  started('aa', 'in-aa');
  started('bb', 'in-bb');
  run(['sessions', 'promote', 'in-aa', 'kept', '--ws', 'aa'], outside);
  run(['sessions', 'promote', 'in-bb', 'mine', '--ws', 'bb'], outside);
  run(['notes', 'add', 'learning', 'Only in aa', '--ws', 'aa'], outside);

  const here = inside('bb');
  expect(run(['sessions', '--ws', 'aa', 'list'], here).stdout).toContain('kept');
  expect(run(['sessions', '--ws=aa', 'list'], here).stdout).not.toContain('mine');
  expect(run(['sessions', '--ws', 'aa', 'list', '--ws', 'bb'], here).stdout).toContain('mine');
  expect(run(['notes', '--ws', 'aa', 'list'], here).stdout).toContain('Only in aa');
  expect(run(['ws', '--ws', 'aa', 'show'], here).stdout).toContain(inside('aa'));

  const renamed = run(['sessions', '--ws', 'aa', 'rename', 'kept', 'moved'], here);
  expect(renamed.status).toBe(0);
  expect(run(['sessions', 'list', '--ws', 'aa'], here).stdout).toContain('moved');
  expect(run(['sessions', 'list', '--ws', 'bb'], here).stdout).toContain('mine');

  for (const command of ['sessions', 'notes', 'ws']) {
    const subcommand = command === 'ws' ? 'show' : 'list';
    const unknown = run([command, '--ws', 'nope', subcommand], here);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('No workspace named nope');
  }
});

binaryTest('the old group commands fail', slow, () => {
  const env = { ...withoutRucher(process.env), RUCHER_HOME: tempDirectory('home-'), NO_COLOR: '1' };
  const run = (...args: string[]) =>
    spawnSync('node', [bin, ...args], { cwd: tempDirectory('outside-'), env, encoding: 'utf8' });
  for (const args of [['groups'], ['group']]) {
    expect(run(...args).status).not.toBe(0);
  }
});

binaryTest('ws show, path and sync take the workspace as their argument', slow, () => {
  const env = { ...withoutRucher(process.env), RUCHER_HOME: tempDirectory('home-'), NO_COLOR: '1' };
  const run = (...args: string[]) =>
    spawnSync('node', [bin, ...args], { cwd: tempDirectory('outside-'), env, encoding: 'utf8' });
  run('ws', 'create', 'aa');
  run('ws', 'create', 'bb');
  expect(run('ws', 'show', 'bb').stdout).toMatch(/^bb\n/);
  expect(run('ws', 'path', 'bb').stdout.trimEnd()).toMatch(/\/bb$/);
  expect(run('ws', 'sync', 'bb').status).toBe(0);
  const both = run('ws', 'show', 'bb', '--ws', 'aa');
  expect(both.status).toBe(1);
  expect(both.stderr).toContain('Two workspaces given: bb and --ws aa');
});

binaryTest('a launch whose harness never starts leaves no session behind', slow, () => {
  const home = tempDirectory('home-');
  const api = tempDirectory('repo-api-');
  // No claude on the PATH: the spawn fails before any process exists.
  const env = { RUCHER_HOME: home, HOME: home, PATH: tempDirectory('bin-'), NO_COLOR: '1' };
  const run = (args: string[]) =>
    spawnSync(process.execPath, [bin, ...args], { cwd: api, env, encoding: 'utf8' });
  run(['ws', 'create', 'demo', '--repos', api]);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = run(['new', 'cache', '--ws', 'demo']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ENOENT');
  }
  expect(run(['sessions', 'list', '--ws', 'demo', '--all']).stdout).not.toContain('cache');
});
