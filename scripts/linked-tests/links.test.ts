import { describe, expect, it } from 'vite-plus/test';
import { addCoverage, merge, select, withoutSession, type Links } from './links.ts';
import { outsideLines } from './outside.ts';

const dependencies = { protocol: [], core: ['protocol'], cli: ['core'], gui: ['protocol'] };
const links: Links = {
  'packages/cli/tests/run.test.ts': {
    ran: { 'packages/core/src/launch.ts': ['launch'] },
    reads: ['docs/workflow.md', 'packages/core/src/', 'plugins/**'],
  },
  'packages/core/tests/launch.test.ts': {
    ran: {
      'packages/core/src/launch.ts': ['launch'],
      'packages/core/tests/helpers.ts': ['shop'],
    },
    reads: [],
  },
};
const all = () => true;

describe('select', () => {
  it('runs the tests of every package that ran the changed file', () => {
    expect(select(['packages/core/src/launch.ts'], links, dependencies, all)).toEqual({
      tests: ['packages/cli/tests/run.test.ts', 'packages/core/tests/launch.test.ts'],
      ran: ['packages/core/src/launch.ts'],
      unknown: [],
      fallback: [],
    });
  });

  it('runs the tests that read a file or listed its folder', () => {
    for (const file of ['docs/workflow.md', 'plugins/claude-code/hooks/hooks.json']) {
      expect(select([file], links, dependencies, all).tests).toEqual([
        'packages/cli/tests/run.test.ts',
      ]);
    }
    expect(select(['docs/workflow.md'], links, dependencies, all).unknown).toEqual([]);
  });

  it('still searches imports for code that is only read', () => {
    const selection = select(['packages/core/src/types.ts'], links, dependencies, all);
    expect(selection.tests).toEqual(['packages/cli/tests/run.test.ts']);
    expect(selection.fallback).toEqual(['cli', 'core']);
  });

  it('runs the tests that ran a changed helper', () => {
    expect(select(['packages/core/tests/helpers.ts'], links, dependencies, all).tests).toEqual([
      'packages/core/tests/launch.test.ts',
    ]);
  });

  it('runs a changed test file, unless it is deleted', () => {
    const changed = ['packages/gui/tests/new.test.ts'];
    expect(select(changed, links, dependencies, all)).toEqual({
      tests: changed,
      ran: [],
      unknown: [],
      fallback: [],
    });
    expect(select(changed, links, dependencies, () => false).tests).toEqual([]);
  });

  it('falls back in the package of an unknown file and in its dependents', () => {
    const selection = select(['packages/core/tests/new.ts'], links, dependencies, all);
    expect(selection.unknown).toEqual(['packages/core/tests/new.ts']);
    expect(selection.fallback).toEqual(['cli', 'core']);
  });

  it('falls back everywhere for an unknown file outside the packages', () => {
    expect(select(['tsconfig.base.json'], links, dependencies, all).fallback).toEqual([
      'cli',
      'core',
      'gui',
      'protocol',
    ]);
  });
});

describe('addCoverage', () => {
  const script = (url: string, ...functions: [string, number][]) => ({
    url,
    functions: functions.map(([functionName, count]) => ({ functionName, ranges: [{ count }] })),
  });

  it('keeps the named functions that ran in the sources of the repo', () => {
    const ran: Record<string, string[]> = {};
    addCoverage(
      ran,
      [
        script('file:///shop/packages/core/src/a.ts', ['used', 1], ['idle', 0]),
        script('/shop/packages/core/src/constants.ts', ['', 1]),
        script('/shop/packages/core/dist/a.mjs', ['used', 1]),
        script('/elsewhere/packages/core/src/a.ts', ['other', 1]),
      ],
      '/shop',
    );
    expect(ran).toEqual({ 'packages/core/src/a.ts': ['used'] });
  });
});

describe('merge', () => {
  it('keeps what an earlier run saw beside what a failed one did', () => {
    const before = { ran: { 'a.ts': ['load'], 'b.ts': ['parse'] }, reads: ['docs/a.md'] };
    const failed = { ran: { 'a.ts': ['open'] }, reads: ['docs/b.md'] };
    expect(merge(before, failed)).toEqual({
      ran: { 'a.ts': ['load', 'open'], 'b.ts': ['parse'] },
      reads: ['docs/a.md', 'docs/b.md'],
    });
    expect(merge(undefined, failed)).toBe(failed);
  });
});

describe('withoutSession', () => {
  it('drops the variables of the session', () => {
    const env = { PATH: '/bin', RUCHER_HOME: '/shop', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/c' };
    expect(withoutSession(env)).toEqual({ PATH: '/bin' });
  });
});

describe('outsideLines', () => {
  const source = [
    "import { a } from './a.ts';",
    'export const LIMIT = 5;',
    'export function f(x: number) {',
    '  return x + LIMIT;',
    '}',
    'const TABLE = {',
    "  one: 'shop',",
    '  run: (x: number) => x,',
    '};',
    '// comment',
    'export const g = async () => a;',
    'const big = [1, 2].filter((x) => x > LIMIT);',
    'interface Shop { name: string }',
  ].join('\n');
  const lines = source.split('\n').map((_, index) => index + 1);

  it('names the lines that hold code no named function covers', () => {
    expect(outsideLines('a.ts', source, lines)).toEqual([2, 6, 7, 12]);
  });

  it('cannot tell for what it does not parse', () => {
    expect(outsideLines('a.vue', '<template />', [1])).toBeUndefined();
  });
});
