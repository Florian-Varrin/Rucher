import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { globalConfigPath } from '@rucher/config';
import { readUntrusted, rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import {
  commandPoints,
  exitFolders,
  readRequest,
  WORKSPACE_PROVIDER,
  notedCommand,
  noteName,
  reservedForm,
  runRefusal,
  settingsList,
  settingsSet,
  withoutRun,
} from '../src/index.ts';
import { gitCalls } from '../src/shell.ts';
import { tempDirectory, testHome } from './helpers.ts';

const heavy = [
  { command: 'pnpm test' },
  { command: 'pnpm build', points: 2 },
  { command: 'playwright test*', points: 8 },
];

test('rucher run is taken out wherever a plain shell command may stand', () => {
  const real = (command: string) => withoutRun(command);
  expect(real('rucher run -- pnpm test')).toEqual({ command: 'pnpm test', reserved: true });
  expect(real('cd shop && FOO=1 rucher run --  pnpm test "a b" > out 2>&1; echo $?')).toEqual({
    command: 'cd shop && FOO=1 pnpm test "a b" > out 2>&1; echo $?',
    reserved: true,
  });
  expect(real('rucher run -- a && /usr/bin/rucher run -- b | rucher run -- c')).toEqual({
    command: 'a && b | c',
    reserved: true,
  });
  expect(real('x=$(rucher run -- a) && (rucher run -- b); timeout 9 rucher run -- c')).toEqual({
    command: 'x=$(a) && (b); timeout 9 c',
    reserved: true,
  });
  expect(real('rucher run -- rucher run -- rm x')).toEqual({ command: 'rm x', reserved: true });
  expect(real('"rucher" run -- a $B')).toEqual({ command: 'a $B', reserved: true });
  expect(real('find . -exec rucher run -- rm {} \\;')).toMatchObject({ unread: true });
  for (const plain of [
    'pnpm test',
    'echo "rucher run -- x"',
    'rucher server run',
    'cat <<E\nrucher run -- x\nE',
  ]) {
    expect(real(plain)).toEqual({ command: plain, reserved: false });
  }
});

test('a rucher run whose command cannot be read is refused', () => {
  for (const command of [
    'rucher run',
    'rucher run --',
    'rucher run -- && rm x',
    'rucher run --noted -- rm x',
    'rucher run rm x',
    'npx rucher run -- rm x',
    'case a in a) rucher run -- rm x;; esac',
    'f() { rucher run -- rm x; }; f',
    'rucher run -- > out.log pnpm test',
    'rucher run -- <<E cat\ngit push\nE',
    'rucher run -- ! git push',
    'rucher run -- { git push; }',
    'rucher run -- (git push)',
    'rucher run -- if git push; then ls; fi',
    'rucher run -- while git push; do ls; done',
    'rucher run -- A=1 ! git push',
    'rucher run -- ! tee /outside/f',
    'rucher run -- (rucher run -- git push)',
    'rucher run -- sh -c "rucher run -- git push"',
    'rucher run -- time ! git push',
    'rucher run -- cd /s; git commit',
    'rucher run -- A=1 cd /s',
    'rucher run -- pushd /s',
    'rucher run -- export GIT_DIR=/s/.git; git commit',
    'rucher run -- eval "git push"',
    'rucher run -- - git push',
    'rucher run -- {git,push}',
    'rucher run -- $CMD git push',
    'rucher run -- A=$B push',
    'bash -c "rucher run -- cd /s; git commit"',
  ]) {
    expect(withoutRun(command), command).toEqual({ unread: true });
    expect(runRefusal(command, [])?.rule, command).toBe('run-unread');
  }
});

test('what a program runs does not move the commands after it', () => {
  for (const command of ['rucher run -- env cd /s; git commit', 'env cd /s; git commit']) {
    expect(gitCalls(command, '/w'), command).toMatchObject([{ dirs: ['/w'] }]);
  }
  expect(gitCalls('command cd /s; git commit', '/w')).toMatchObject([{ dirs: ['/s'] }]);
});

test('what rucher run goes by cannot be set for it', () => {
  for (const command of [
    'RUCHER_COMMAND_MARK=1 rucher run -- pnpm test',
    'export RUCHER_COMMAND_CHANNEL=; rucher run -- pnpm test',
    'env -u "RUCHER_COMMAND_CHANNEL" rucher run -- pnpm test',
    'bash -c "RUCHER_COMMAND_MARK=1 rucher run -- pnpm test"',
  ]) {
    expect(runRefusal(command, [])?.reason, command).toContain('set by Rucher');
  }
  expect(runRefusal('rucher run -- a && echo $RUCHER_COMMAND_MARK', [])).toBeUndefined();
});

test('the guard reads what follows rucher run', () => {
  for (const command of [
    'rucher run -- git push',
    'rucher run -- FOO=1 git push',
    'cd x && rucher run -- timeout 5 git push',
    'rucher run -- bash -c "git push"',
    'bash -c "rucher run -- git push"',
  ]) {
    expect(
      gitCalls(command, '/w').map((call) => call.verb),
      command,
    ).toEqual(['push']);
  }
});

test('a heavy command is known whatever stands around it, and given with rucher run', () => {
  const form = (command: string) => reservedForm(command, heavy);
  expect(form('pnpm test')).toBe('rucher run -- pnpm test');
  expect(form('cd shop && CI=1 pnpm  test > out.log 2>&1')).toBe(
    'cd shop && CI=1 rucher run -- pnpm  test > out.log 2>&1',
  );
  expect(form('timeout 600 pnpm test | tail')).toBe('rucher run -- timeout 600 pnpm test | tail');
  expect(form('time pnpm test')).toBe('time rucher run -- pnpm test');
  expect(form('bash -c "pnpm test"')).toBe('rucher run -- bash -c "pnpm test"');
  expect(form("eval 'pnpm test'")).toContain('rucher run -- bash -c ');
  expect(form('/usr/bin/pnpm build')).toBe('rucher run -- /usr/bin/pnpm build');
  expect(form('playwright test cart.spec.ts')).toBe('rucher run -- playwright test cart.spec.ts');
  // A second one in the same line still asks for its own.
  expect(form('rucher run -- pnpm test && pnpm build')).toBe(
    'rucher run -- pnpm test && rucher run -- pnpm build',
  );
  for (const light of [
    'pnpm test cart.test.ts',
    'pnpm testing',
    'echo pnpm test',
    'git commit -m "pnpm test"',
    'rucher run -- pnpm test',
    'bash -c "rucher run -- pnpm test"',
  ]) {
    expect(form(light), light).toBeUndefined();
  }
  expect(runRefusal('pnpm test', heavy)).toMatchObject({
    rule: 'heavy-command',
    reason: expect.stringContaining('exactly as: rucher run -- pnpm test'),
  });
});

test('what is refused comes back in a form that passes', () => {
  const listed = [...heavy, { command: 'source all.sh' }];
  for (const command of ['command -p pnpm test', 'source all.sh']) {
    expect(runRefusal(reservedForm(command, listed)!, listed), command).toBeUndefined();
  }
  for (const command of ['pnpm test', 'cd a && timeout 9 pnpm build | tail', "eval 'pnpm test'"]) {
    expect(runRefusal(reservedForm(command, heavy)!, heavy)).toBeUndefined();
  }
});

test('the points of a command are those of its entry, 4 by default', () => {
  expect(commandPoints('make all', heavy)).toBe(4);
  expect(commandPoints('pnpm test', heavy)).toBe(4);
  expect(commandPoints('cd x && pnpm build', heavy)).toBe(2);
  expect(commandPoints('pnpm build && playwright test', heavy)).toBe(8);
});

test('a noted command is found however deep it is quoted', () => {
  const command = `printf 'a b' && echo "it's"`;
  const quote = (text: string) => `'${text.replaceAll("'", `'"'"'`)}'`;
  const line = `source snapshot 2>/dev/null || true && eval ${quote(command)} < /dev/null && pwd -P`;
  const note = noteName(command);
  expect(notedCommand([line], [note])).toEqual({ note, command });
  expect(notedCommand(['bwrap', `sh -c ${quote(line)}`], [note])).toEqual({ note, command });
  expect(notedCommand([line], [noteName('other')])).toBeUndefined();
});

test('only a plain file of a reasonable size is read from a folder others write', () => {
  const folder = tempDirectory('untrusted-');
  const path = (name: string) => join(folder, name);
  writeFileSync(path('plain'), 'text');
  symlinkSync(path('plain'), path('link'));
  mkdirSync(path('folder'));
  expect(readUntrusted(path('plain'), 4)).toBe('text');
  expect(readUntrusted(path('plain'), 3)).toBeUndefined();
  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [path('pipe')]);
    // It would otherwise wait for a writer for ever.
    expect(readUntrusted(path('pipe'), 10)).toBeUndefined();
    expect(readUntrusted(path('link'), 10)).toBeUndefined();
  }
  expect(readUntrusted(path('folder'), 10)).toBeUndefined();
  expect(readUntrusted(path('missing'), 10)).toBeUndefined();
});

test('heavy sits under the check command and a records write keeps command and points', () => {
  const env = testHome();
  const global = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(global), { recursive: true });
  writeFileSync(global, '{}\n');
  const keys = settingsList(env, {})
    .settings.filter((row) => row.category === 'general')
    .map((row) => row.key);
  expect(keys.indexOf('heavy')).toBe(keys.indexOf('apply.check') + 1);
  settingsSet(env, {
    key: 'heavy',
    value: [
      { command: 'pnpm test', points: '4' },
      { command: 'playwright test*', points: '8' },
    ],
  });
  expect(JSON.parse(readFileSync(global, 'utf8')).heavy).toEqual([
    { command: 'pnpm test', points: 4 },
    { command: 'playwright test*', points: 8 },
  ]);
  expect(settingsList(env, {}).settings.find((row) => row.key === 'heavy')?.value).toEqual([
    { command: 'pnpm test', points: 4 },
    { command: 'playwright test*', points: 8 },
  ]);
});

test('a return code is that of the line only without anything that can hide one', () => {
  for (const command of [
    'pnpm test',
    'CI=1 pnpm test > out.log 2>&1',
    'pnpm build && pnpm test &> out.log',
    "bash -c 'pnpm build && pnpm test'",
    "pnpm test -g 'a | b; c'",
  ]) {
    expect(exitFolders(command, '/shop'), command).toEqual(['/shop']);
  }
  expect(exitFolders('cd api && pnpm test', '/shop')).toEqual(['/shop', '/shop/api']);
  expect(exitFolders("bash -lc 'pnpm test'", '/shop')).toEqual(['/shop']);
  for (const command of [
    'cd /other && bash run-tests.sh',
    'cd /other && CI=1 zsh ./t.sh',
    'bash t.sh --dir /other',
  ]) {
    expect(exitFolders(command, '/shop'), command).toEqual(['/shop', '/other']);
  }
  expect(exitFolders('env -i -u CI pnpm test', '/shop')).toEqual(['/shop']);
  for (const command of [
    'pnpm -C /other test',
    'pnpm --dir /other test',
    'pnpm --dir=/other test',
    'npm --prefix /other test',
    'make -C /other',
    'make -sC/other',
    'yarn --cwd /other test',
    'cargo test --manifest-path=/other',
    "bash -c 'pnpm -C /other test'",
  ]) {
    expect(exitFolders(command, '/shop'), command).toEqual(['/shop', '/other']);
  }
  for (const command of [
    'pnpm test | tail',
    'pnpm test |& tail',
    'pnpm test; echo done',
    'pnpm test || true',
    'pnpm test &',
    'pnpm test\necho done',
    '! pnpm test',
    'echo $(pnpm test)',
    'echo `pnpm test`',
    'if pnpm test; then ls; fi',
    "trap 'exit 0' EXIT && pnpm test",
    'find . -exec pnpm test {} \\;',
    "bash -c 'pnpm test | tail'",
    'bash -c "$SCRIPT"',
    'bash -c "bash -c \'pnpm test | tail\'"',
    'cd $DIR && pnpm test',
    'cd - && pnpm test',
    'cd $DIR && sh run-tests.sh',
    'pushd /other && bash t.sh',
    'env -C /other pnpm test',
    'env -iC /other pnpm test',
    "env -S 'pnpm test'",
    'sudo -D /other pnpm test',
    'sudo -i pnpm test',
    "bash -Ec 'false | tail'",
    "bash -c -e 'false | tail'",
    'bash -c "bash -lc \'false | tail\'"',
    "bash <<< 'false | tail'",
    "bash -c $'false\\necho ok'",
    'script -qc false /dev/null',
    'setsid pnpm test',
    "fish -c 'false | tail'",
    'time ! pnpm test',
    'pnpm -C "$DIR" test',
    'make --directory=$DIR',
  ]) {
    expect(exitFolders(command, '/shop'), command).toBeUndefined();
  }
});

test('the folder of a request is kept only when it is a plain absolute path', () => {
  const path = join(tempDirectory(), 'request.json');
  const read = (folder: unknown) => {
    writeFileSync(path, JSON.stringify({ state: 'asking', command: 'a', beat: 1, folder }));
    return readRequest(path);
  };
  expect(read('/shop')?.folder).toBe('/shop');
  for (const folder of [undefined, 3, 'shop', '/a\0b', `/${'a'.repeat(5000)}`]) {
    expect(read(folder)).toMatchObject({ command: 'a' });
    expect(read(folder)).not.toHaveProperty('folder');
  }
});

test('the code of a worktree names its files, committed or not', async () => {
  const root = tempDirectory('shop-');
  const repo = join(root, 'shop-api');
  const other = join(root, 'shop-web');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(other);
  git('init', '-q');
  writeFileSync(join(repo, '.gitignore'), 'dist/\n');
  writeFileSync(join(repo, 'src', 'cart.ts'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const agent = { isolatedSpace: repo, providerData: null } as Parameters<
    typeof WORKSPACE_PROVIDER.codeOf
  >[0];
  const code = (...folders: string[]) =>
    WORKSPACE_PROVIDER.codeOf(agent, folders.length ? folders : [repo], process.env);

  writeFileSync(join(repo, 'src', 'new.ts'), 'two\n');
  const before = await code();
  expect(before).toMatch(/^[0-9a-f]{40}$/);
  mkdirSync(join(repo, 'dist'));
  writeFileSync(join(repo, 'dist', 'out.js'), 'built\n');
  expect(await code(join(repo, 'src'))).toBe(before);
  git('add', '.');
  git('commit', '-q', '-m', 'second');
  expect(await code()).toBe(before);
  writeFileSync(join(repo, 'src', 'cart.ts'), 'three\n');
  expect(await code()).not.toBe(before);

  expect(await code(repo, other)).toBeUndefined();
  expect(await code(join(repo, 'dist'))).toBeUndefined();
  symlinkSync(other, join(repo, 'web'));
  expect(await code(join(repo, 'web'))).toBeUndefined();
  expect(
    await WORKSPACE_PROVIDER.codeOf({ ...agent, isolatedSpace: null }, [repo], process.env),
  ).toBeUndefined();

  // A nested repo, whose files the tree would not follow.
  mkdirSync(join(repo, 'vendor'));
  const inner = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: join(repo, 'vendor'),
    });
  inner('init', '-q');
  inner('commit', '-q', '--allow-empty', '-m', 'first');
  expect(await code()).toBeUndefined();

  rmSync(repo, { recursive: true, force: true });
  expect(await code()).toBeUndefined();
});
