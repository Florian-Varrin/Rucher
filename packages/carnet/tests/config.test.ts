import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type CarnetError,
  globalConfigPath,
  loadGlobalConfig,
  parseConfig,
  resolveConfig,
  resolveRun,
  sourceLabel,
} from '../src/index.ts';
import { testHome } from './helpers.ts';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as CarnetError).code;
  }
}

const parse = (value: unknown) => parseConfig(value, 'test');

test('short forms flatten to the long ones', () => {
  const short = parse({
    run: { default: 'claude/opus', review: 'cursor/grok-4.7' },
    autonomy: 'assist',
    decider: 'cloudflare/clef-flash',
    context: { coldAbove: '80k' },
  });
  const long = parse({
    run: {
      default: { backend: 'claude', model: 'opus' },
      kinds: { review: { backend: 'cursor', model: 'grok-4.7' } },
    },
    autonomy: { profile: 'assist' },
    decide: { model: 'cloudflare/clef-flash' },
    context: { coldAbove: 80000 },
  });
  expect(short).toEqual(long);
  expect(parse({ run: { default: 'claude' } }).get('run.default')).toEqual({ backend: 'claude' });
  expect(
    parse({ autonomy: { budget: { tokens: '2M', timeout: '4h' } } }).get('autonomy.budget.timeout'),
  ).toBe(14400);
  expect(parse({ autonomy: { budget: { timeout: '30m' } } }).get('autonomy.budget.timeout')).toBe(
    1800,
  );
  expect(parse({ autonomy: { budget: { tokens: '2M' } } }).get('autonomy.budget.tokens')).toBe(
    2_000_000,
  );
});

test('unknown keys, bad values and literal secrets are refused', () => {
  expect(() => parse({ atonomy: 'auto' })).toThrow('test: unknown key atonomy');
  expect(() => parse({ autonomy: { gestures: { merge: 'auto' } } })).toThrow(
    'unknown key autonomy.gestures.merge',
  );
  expect(() => parse({ run: { default: 'gpt/4' } })).toThrow('run uses a backend');
  expect(() => parse({ decider: 'clef' })).toThrow('provider/model');
  expect(() => parse({ providers: { cloudflare: { token: 'abc' } } })).toThrow('use env:NAME');
  expect(() => parse({ decide: { decisions: { permission: { above: 2 } } } })).toThrow(
    'decide.decisions.permission.above',
  );
  expect(codeOf(() => parse({ context: { coldAbove: 'lots' } }))).toBe('CONFIG_INVALID');
  expect(parse({ waves: { launch: 'auto' } }).get('waves.launch')).toBe('auto');
  expect(
    parse({ providers: { ollama: { url: 'http://spark:11434', local: true } } }).get(
      'providers.ollama.local',
    ),
  ).toBe(true);
});

test('no config resolves to profile off: confirm, everything human, every kind on claude', () => {
  const { values, sources, problems } = resolveConfig();
  expect(values.get('autonomy.profile')).toBe('off');
  expect(values.get('waves.launch')).toBe('confirm');
  expect(values.get('autonomy.gestures.apply')).toBe('human');
  expect(values.get('decide.decisions.permission.mode')).toBe('off');
  expect(values.get('apply.target')).toBe('main');
  expect(values.get('decide.model')).toBe('none');
  expect(values.get('context.coldAbove')).toBe(80000);
  expect(sourceLabel(sources.get('waves.launch')!)).toBe('profile off');
  expect(sourceLabel(sources.get('context.coldAbove')!)).toBe('default');
  expect(problems).toEqual([]);
  const research = resolveRun({ kind: 'research', context: 'cold', host: 'claude-code' });
  expect(research.backend).toBe('claude');
  expect(research.model).toBeUndefined();
  const review = resolveRun({ kind: 'review', context: 'cold', host: 'claude-code' });
  expect(review.backend).toBe('claude');
  expect(review.model).toBeUndefined();
});

test('a profile overwrites lower levels for its keys, the same level corrects it', () => {
  const global = parse({ autonomy: { gestures: { commit: 'human', read: 'auto' } } });
  const bot = resolveConfig({ global, workspace: parse({ autonomy: 'bot' }) });
  expect(bot.values.get('autonomy.gestures.commit')).toBe('auto');
  expect(bot.values.get('autonomy.gestures.read')).toBe('auto');
  expect(bot.values.get('apply.target')).toBe('branch');
  expect(bot.values.get('waves.launch')).toBe('auto');
  expect(bot.sources.get('autonomy.gestures.commit')).toEqual({
    level: 'workspace',
    origin: 'profile bot',
  });
  expect(bot.problems).toEqual([]);
  const corrected = resolveConfig({
    workspace: parse({ autonomy: { profile: 'bot', gestures: { commit: 'human' } } }),
  });
  expect(corrected.values.get('autonomy.gestures.commit')).toBe('human');
  expect(sourceLabel(corrected.sources.get('autonomy.gestures.commit')!)).toBe('workspace · key');
  const kept = resolveConfig({
    global: parse({ autonomy: 'auto' }),
    workspace: parse({ autonomy: { gestures: { apply: 'human' } } }),
  });
  expect(kept.values.get('autonomy.profile')).toBe('auto');
  expect(kept.values.get('autonomy.gestures.plan')).toBe('auto');
  expect(kept.values.get('autonomy.gestures.apply')).toBe('human');
  expect(codeOf(() => resolveConfig({ global: parse({ autonomy: 'nope' }) }))).toBe(
    'CONFIG_INVALID',
  );
});

test('the resolved tree is checked: commit or push auto only on a task branch, decider provider known', () => {
  const { problems } = resolveConfig({
    global: parse({ autonomy: { gestures: { commit: 'auto' } }, decider: 'mine/d1' }),
  });
  expect(problems).toHaveLength(2);
  expect(problems[0]).toContain('autonomy.gestures.commit');
  expect(problems[1]).toContain('unknown provider mine');
  expect(
    resolveConfig({
      global: parse({ decider: 'mine/d1', providers: { mine: { url: 'http://x' } } }),
    }).problems,
  ).toEqual([]);
});

test('run pairs: per kind beats default at any level, a model alone keeps the backend below', () => {
  const global = parse({ run: { review: 'claude/opus' } });
  const workspace = parse({ run: { default: 'claude/haiku' } });
  expect(
    resolveRun({
      kind: 'review',
      context: 'cold',
      host: 'claude-code',
      config: { global, workspace },
    }),
  ).toMatchObject({ model: 'opus', source: { level: 'global', origin: 'key' } });
  expect(
    resolveRun({
      kind: 'plan',
      context: 'cold',
      host: 'claude-code',
      config: { global, workspace },
    }),
  ).toMatchObject({ model: 'haiku', key: 'run.default' });
  expect(
    resolveRun({
      kind: 'review',
      context: 'cold',
      host: 'claude-code',
      override: { model: 'sonnet' },
      config: { global },
    }),
  ).toMatchObject({ backend: 'claude', model: 'sonnet', source: { level: 'session' } });
  expect(
    resolveRun({ kind: 'review', context: 'cold', host: 'rucher', override: { model: 'x' } }),
  ).toMatchObject({ backend: 'claude', model: 'x' });
});

test('a kind without its own run pair takes the nearest one it extends, then run.default', () => {
  const global = parse({ run: { default: 'claude/haiku', review: 'claude/opus' } });
  const workspace = parse({ run: { 'security-review': 'claude/sonnet' } });
  const run = (
    kind: string,
    bases: string[],
    config: { global: typeof global; workspace?: typeof workspace },
  ) => resolveRun({ kind, bases, context: 'cold', host: 'claude-code', config });
  expect(run('deep-review', ['security-review', 'review'], { global })).toMatchObject({
    model: 'opus',
    key: 'run.kinds.review',
  });
  expect(run('deep-review', ['security-review', 'review'], { global, workspace })).toMatchObject({
    model: 'sonnet',
    key: 'run.kinds.security-review',
  });
  expect(run('notes', ['research'], { global })).toMatchObject({
    model: 'haiku',
    key: 'run.default',
  });
});

test('the claude-code host refuses another backend', () => {
  const workspace = parse({ run: { review: 'cursor/grok-4.7' } });
  expect(() =>
    resolveRun({ kind: 'review', context: 'cold', host: 'claude-code', config: { workspace } }),
  ).toThrow('workspace run.kinds.review asks cursor/grok-4.7 for review');
  expect(
    resolveRun({ kind: 'review', context: 'cold', host: 'rucher', config: { workspace } }),
  ).toMatchObject({ backend: 'cursor', model: 'grok-4.7' });
  expect(
    codeOf(() =>
      resolveRun({
        kind: 'research',
        context: 'cold',
        host: 'claude-code',
        override: { backend: 'cursor' },
      }),
    ),
  ).toBe('BACKEND_UNAVAILABLE');
});

test('a fork and a promotion keep their pair and refuse an override', () => {
  const parent = { backend: 'claude' as const, model: 'opus' };
  expect(resolveRun({ kind: 'plan', context: 'fork', host: 'claude-code', parent })).toEqual({
    ...parent,
    source: 'parent',
  });
  expect(
    resolveRun({ kind: 'plan', context: 'fork', host: 'claude-code', parent, override: parent }),
  ).toMatchObject(parent);
  expect(() =>
    resolveRun({
      kind: 'plan',
      context: 'fork',
      host: 'claude-code',
      override: { model: 'haiku' },
    }),
  ).toThrow("A fork keeps the main's backend and model");
  expect(
    codeOf(() =>
      resolveRun({
        kind: 'implement',
        context: 'promote',
        host: 'claude-code',
        parent,
        override: { model: 'haiku' },
      }),
    ),
  ).toBe('RUN_FIXED');
});

test('the global file lives in the config folder and may be missing', () => {
  const env = testHome();
  expect(globalConfigPath(env)).toBe(`${env.RUCHER_HOME}/config/config.json`);
  expect(loadGlobalConfig(env).size).toBe(0);
  mkdirSync(dirname(globalConfigPath(env)), { recursive: true });
  writeFileSync(globalConfigPath(env), JSON.stringify({ run: { default: 'claude/opus' } }));
  expect(loadGlobalConfig(env).get('run.default')).toEqual({ backend: 'claude', model: 'opus' });
  writeFileSync(globalConfigPath(env), '{');
  expect(() => loadGlobalConfig(env)).toThrow(`${globalConfigPath(env)}: invalid JSON`);
  expect(globalConfigPath({ HOME: '/h', XDG_CONFIG_HOME: '/x' })).toBe('/x/rucher/config.json');
});
