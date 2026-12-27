import { expect, test } from 'vite-plus/test';
import { main } from '../src/main.ts';
import { refuseUnknownFlags } from '../src/unknown-flags.ts';

const refusal = (line: string) => refuseUnknownFlags(main, line.split(' '));

test('a mistyped flag is refused with the right one named', async () => {
  expect(await refusal('ws create shop --repo /code/shop-api')).toBe(
    'error: unknown flag --repo for rucher ws create\n  did you mean --repos?\n',
  );
});

test.each([
  ['status -x', '-x', 'rucher status'],
  ['ws --verbose', '--verbose', 'rucher ws'],
  ['ws show --wat=1', '--wat', 'rucher ws show'],
  ['ref list --no-such', '--no-such', 'rucher ref list'],
  ['new cart --model opus', '--model', 'rucher new'],
  ['--nope status', '--nope', 'rucher'],
  ['sessions --all clean', '--all', 'rucher sessions'],
  ['sessions --all list', '--all', 'rucher sessions'],
  ['config --sources check', '--sources', 'rucher config'],
  ['ref --all add a.md', '--all', 'rucher ref'],
])('`rucher %s` is refused', async (line, flag, command) => {
  expect(await refusal(line)).toContain(`unknown flag ${flag} for ${command}\n`);
});

test.each([
  '--version',
  '--help',
  'ws create shop --repos /code/a,/code/b',
  'ws create shop --repos=/code/a',
  'ws --ws shop',
  'ws --ws shop show',
  'ws show --ws shop',
  'sessions --all',
  'ws --ws shop sync',
  'status -w --interval 2 --no-color',
  'status -s cart',
  'status -scart',
  'log -n 5 --agents --md',
  'new cart --ws shop -- --model opus',
  'resume cart -- --verbose',
  'complete -- resume --ws shop',
  'update --json --check --yes',
  'server start --json',
  'hook session-start',
  'mcp',
])('`rucher %s` is accepted', async (line) => {
  expect(await refusal(line)).toBeUndefined();
});
