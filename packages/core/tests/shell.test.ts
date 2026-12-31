import { expect, test } from 'vite-plus/test';
import { gitCalls, shellCommands } from '../src/shell.ts';

const words = (command: string) =>
  shellCommands(command, '/w').map((cmd) => cmd.words.map((word) => word.text));

test('quotes and escapes make one word, and text in them is not a command', () => {
  expect(words(`echo "a \\"b\\" c" 'd e' f\\ g`)).toEqual([['echo', 'a "b" c', 'd e', 'f g']]);
  expect(words('grep "git commit; git push" docs')).toEqual([
    ['grep', 'git commit; git push', 'docs'],
  ]);
});

test('separators, subshells and substitutions start new commands', () => {
  expect(words('a && b || c; d | e & f')).toEqual([['a'], ['b'], ['c'], ['d'], ['e'], ['f']]);
  expect(words('(cd x && git commit)')).toEqual([['git', 'commit']]);
  expect(words('echo $(git stash) "`git push`"').map((cmd) => cmd[0])).toEqual([
    'git',
    'git',
    'echo',
  ]);
});

test('comments, heredoc bodies and redirect targets are not commands', () => {
  expect(words('ls # git commit')).toEqual([['ls']]);
  expect(words("cat > r.md <<'EOF'\ngit commit -m x\nEOF\nls")).toEqual([['cat'], ['ls']]);
  expect(words('cat <<-END\n\tgit push\n\tEND\npwd')).toEqual([['cat'], ['pwd']]);
  expect(words('cat <<A <<B\ngit push\nA\ngit commit\nB\nls')).toEqual([['cat'], ['ls']]);
  expect(words('wc <<< "git push" 2> err')).toEqual([['wc']]);
});

test('an unterminated quote or heredoc never throws', () => {
  expect(() => shellCommands('echo "open', '/w')).not.toThrow();
  expect(() => shellCommands('cat <<EOF\nnever closed', '/w')).not.toThrow();
});

test('each command runs in the directory its cd left, scoped by subshells and pipes', () => {
  const cwds = (command: string) => shellCommands(command, '/w').map((cmd) => cmd.cwd);
  expect(cwds('cd a && ls; cd /b && ls')).toEqual(['/w/a', '/b']);
  expect(cwds('(cd /x && ls); ls')).toEqual(['/x', '/w']);
  expect(cwds('cd /x | true; ls')).toEqual(['/w', '/w']);
  expect(cwds('cd - && ls')).toEqual([undefined]);
  expect(cwds('cd $DIR && ls')).toEqual([undefined]);
});

test('git calls carry their verb, subcommand and every directory they act on', () => {
  expect(gitCalls('git --no-pager -c user.name="A B" -C x commit -m y', '/w')).toEqual([
    { verb: 'commit', sub: undefined, dirs: ['/w/x'] },
  ]);
  expect(gitCalls('/usr/bin/git stash list', '/w')).toEqual([
    { verb: 'stash', sub: 'list', dirs: ['/w'] },
  ]);
  expect(gitCalls('GIT_DIR=/r/.git git --work-tree=t push', '/w')[0]?.dirs).toEqual([
    '/w',
    '/w/t',
    '/r/.git',
  ]);
  expect(gitCalls('git --version', '/w')).toEqual([]);
  expect(gitCalls("bash -c 'git commit -m x'", '/w')[0]?.verb).toBe('commit');
  expect(gitCalls('xargs -n1 git push', '/w')[0]?.verb).toBe('push');
  expect(gitCalls('git -c alias.ci=commit ci', '/w')[0]?.verb).toBe('commit');
});

test('sh -c strings are read one level deep only', () => {
  expect(gitCalls(`bash -c "bash -c 'git commit'"`, '/w')).toEqual([]);
});

test.each([
  'timeout 9 git commit -m x',
  '/usr/bin/timeout 9 git commit -m x',
  '/usr/bin/env A=1 /usr/bin/nice git commit',
  'timeout -k 1 -s TERM 9 git commit',
  'nice -n 5 git commit',
  'stdbuf -oL git commit',
  'stdbuf -o L git commit',
  'setsid -w git commit',
  'find . -name a -exec git commit -m x \\;',
  'find . -execdir git commit {} +',
])('sees the git call in %s', (command) => {
  expect(gitCalls(command, '/repo').map((call) => call.verb)).toEqual(['commit']);
});
