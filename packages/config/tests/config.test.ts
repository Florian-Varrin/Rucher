import {
  globalConfigPath,
  keysPath,
  loadGlobalConfig,
  parseKeys,
  workspaceConfig,
  obsoleteKeys,
  parseConfig,
  resolveConfig,
  resolveDeliver,
  chooseRun,
  type ChooseRunInput,
  requireRun,
  sourceLabel,
} from '../src/index.ts';
import { type RucherError } from '@rucher/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { userFolder } from './helpers.ts';

// What a launch gets: the choice, unless something stops it.
const launchRun = (input: ChooseRunInput) => requireRun(chooseRun(input));

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as RucherError).code;
  }
}

const parse = (value: unknown) => parseConfig(value, 'test');

test('short forms flatten to the long ones', () => {
  const short = parse({
    run: { default: 'claude-code/opus', review: 'grok-build/grok-4.7' },
    autonomy: 'assist',
    decider: 'cloudflare/clef-flash',
    context: { coldAbove: '80k' },
  });
  const long = parse({
    run: {
      default: { harness: 'claude-code', model: 'opus' },
      kinds: { review: { harness: 'grok-build', model: 'grok-4.7' } },
    },
    autonomy: { profile: 'assist' },
    decide: { model: 'cloudflare/clef-flash' },
    context: { coldAbove: 80000 },
  });
  expect(short).toEqual(long);
  expect(parse({ run: { default: 'claude-code' } }).get('run.default')).toEqual({
    harness: 'claude-code',
  });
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
  expect(() => parse({ run: { default: 'gpt/4' } })).toThrow('run uses a harness');
  expect(() => parse({ run: { review: 'cursor/grok-4.7' } })).toThrow('not cursor');
  expect(() => parse({ decider: 'clef' })).toThrow('provider/model');
  expect(() => parse({ providers: { cloudflare: { token: 'abc' } } })).toThrow('use env:NAME');
  expect(() => parse({ decide: { decisions: { launch: { above: 2 } } } })).toThrow(
    'decide.decisions.launch.above',
  );
  expect(codeOf(() => parse({ context: { coldAbove: 'lots' } }))).toBe('CONFIG_INVALID');
  expect(parse({ context: { compactAt: '150k' } }).get('context.compactAt')).toBe(150_000);
  expect(codeOf(() => parse({ context: { compactAt: '80k' } }))).toBe('CONFIG_INVALID');
  expect(parse({ context: { compactAbove: '200k' } }).get('context.compactAbove')).toBe(200_000);
  expect(parse({ context: { compactAbove: 120 } }).get('context.compactAbove')).toBe(120);
  expect(codeOf(() => parse({ context: { compactAbove: 'lots' } }))).toBe('CONFIG_INVALID');
  expect(parse({ waves: { launch: 'auto' } }).get('waves.launch')).toBe('auto');
  expect(
    parse({ providers: { ollama: { url: 'http://spark:11434', local: true } } }).get(
      'providers.ollama.local',
    ),
  ).toBe(true);
});

test('the permission mode follows the built-in profile, an override wins', () => {
  const modes = (autonomy: unknown) =>
    resolveConfig({ workspace: parse({ autonomy }) }).values.get('autonomy.permissions');
  expect(modes('off')).toBe('default');
  expect(modes('assist')).toBe('default');
  expect(modes('auto')).toBe('auto');
  expect(modes('bot')).toBe('auto');
  expect(modes({ profile: 'auto', permissions: 'default' })).toBe('default');
});

test('obsolete permission keys are dropped with a warning, not refused', () => {
  const source = parse({
    autonomy: { gestures: { permission: 'human' } },
    decide: { decisions: { permission: { mode: 'on' } } },
  });
  expect(source.has('autonomy.gestures.permission')).toBe(false);
  expect(source.has('decide.decisions.permission.mode')).toBe(false);
  expect(obsoleteKeys({ autonomy: { gestures: { permission: 'human' } } })).toEqual([
    'autonomy.gestures.permission',
  ]);
});

test('an old compactAbove percent is ignored, never refused', () => {
  const source = parse({ context: { compactAbove: 80 } });
  expect(source.has('context.compactAbove')).toBe(false);
  expect(parse({ context: { compactAbove: 1 } }).has('context.compactAbove')).toBe(false);
  expect(parse({ context: { compactAbove: 100 } }).has('context.compactAbove')).toBe(false);
  expect(resolveConfig({ global: source }).values.get('context.compactAbove')).toBe(200_000);
});

test('no config resolves to profile off: confirm, everything human, every kind on claude', () => {
  const { values, sources, problems } = resolveConfig();
  expect(values.get('autonomy.profile')).toBe('off');
  expect(values.get('waves.launch')).toBe('confirm');
  expect(values.get('autonomy.gestures.apply')).toBe('human');
  expect(values.get('autonomy.permissions')).toBe('default');
  expect(values.has('deliver')).toBe(false);
  expect(values.get('decide.model')).toBe('none');
  expect(values.get('context.coldAbove')).toBe(180000);
  expect(values.get('context.compactAbove')).toBe(200000);
  expect(sourceLabel(sources.get('waves.launch')!)).toBe('profile off');
  expect(sourceLabel(sources.get('context.coldAbove')!)).toBe('default');
  expect(sourceLabel(sources.get('context.compactAbove')!)).toBe('default');
  expect(problems).toEqual([]);
  const research = launchRun({ kind: 'research', context: 'cold', interface: 'claude-code' });
  expect(research.harness).toBe('claude-code');
  expect(research.model).toBeUndefined();
  const review = launchRun({ kind: 'review', context: 'cold', interface: 'claude-code' });
  expect(review.harness).toBe('claude-code');
  expect(review.model).toBeUndefined();
});

test('a profile overwrites lower levels for its keys, the same level corrects it', () => {
  const global = parse({ autonomy: { gestures: { commit: 'human', read: 'auto' } } });
  const bot = resolveConfig({ global, workspace: parse({ autonomy: 'bot' }) });
  expect(bot.values.get('autonomy.gestures.commit')).toBe('auto');
  expect(bot.values.get('autonomy.gestures.read')).toBe('auto');
  expect(bot.values.get('deliver')).toEqual({ level: 'pr', target: 'task' });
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

test('the resolved tree is checked: push auto only on a task branch, decider provider known', () => {
  const { problems } = resolveConfig({
    global: parse({ autonomy: { gestures: { push: 'auto' } }, decider: 'mine/d1' }),
  });
  expect(problems).toHaveLength(2);
  expect(problems[0]).toContain('autonomy.gestures.push: auto needs');
  expect(problems[1]).toContain('unknown provider mine');
  expect(
    resolveConfig({ global: parse({ autonomy: { gestures: { commit: 'auto' } } }) }).problems,
  ).toEqual([]);
  expect(
    resolveConfig({
      global: parse({ decider: 'mine/d1', providers: { mine: { url: 'http://x' } } }),
    }).problems,
  ).toEqual([]);
});

test('deliver: a level alone or with a target, per kind like run, each value replaced whole', () => {
  const source = parse({
    deliver: { level: 'commit', kinds: { implement: { level: 'pr', target: 'own' } } },
  });
  expect(source.get('deliver')).toEqual({ level: 'commit', target: 'main' });
  expect(source.get('deliver.kinds.implement')).toEqual({ level: 'pr', target: 'own' });
  expect(parse({ deliver: 'isolated' }).get('deliver')).toEqual({
    level: 'isolated',
    target: 'main',
  });
  const over = resolveConfig({
    global: parse({ deliver: { level: 'pr', target: 'own' } }),
    workspace: parse({ deliver: 'isolated' }),
  });
  expect(over.values.get('deliver')).toEqual({ level: 'isolated', target: 'main' });
  expect(() => parse({ deliver: { target: 'own' } })).toThrow(/target needs a level/);
  expect(() => parse({ apply: { target: 'branch' } })).toThrow(
    /apply.target was replaced by deliver/,
  );
  expect(resolveConfig({ global: parse({ deliver: 'pr' }) }).problems).toEqual([
    'deliver: level pr needs target task or own: nothing pushes the main branch',
  ]);
  expect(
    resolveConfig({
      global: parse({ deliver: { kinds: { free: { level: 'apply', target: 'own' } } } }),
    }).problems[0],
  ).toContain('deliver.kinds.free: level apply');
});

test('a profile replaces the lower one whole: bot deliver goes, keys stay', () => {
  const switched = resolveConfig({
    global: parse({ autonomy: 'bot', waves: { launch: 'confirm' } }),
    workspace: parse({ autonomy: 'auto' }),
  });
  expect(switched.values.has('deliver')).toBe(false);
  expect(switched.values.get('autonomy.gestures.commit')).toBe('human');
  expect(switched.values.get('waves.launch')).toBe('auto');
  const kept = resolveConfig({
    global: parse({ autonomy: 'bot', deliver: { level: 'commit', target: 'own' } }),
    workspace: parse({ autonomy: 'off' }),
  });
  expect(kept.values.get('deliver')).toEqual({ level: 'commit', target: 'own' });
  expect(kept.problems).toEqual([]);
});

test('deliver resolves kind default, then config per kind or nearest base, then launch', () => {
  const config = {
    global: parse({ deliver: { level: 'commit', kinds: { implement: 'isolated' } } }),
  };
  const kindDefault = { level: 'apply', target: 'main' } as const;
  expect(resolveDeliver({ kind: 'implement', kindDefault }).value).toEqual(kindDefault);
  expect(resolveDeliver({ kind: 'implement', kindDefault, config })).toEqual({
    value: { level: 'isolated', target: 'main' },
    source: {
      key: 'deliver.kinds.implement',
      source: { level: 'global', origin: 'key' },
    },
  });
  expect(
    resolveDeliver({ kind: 'secure-implement', bases: ['implement'], kindDefault, config }).value,
  ).toEqual({ level: 'isolated', target: 'main' });
  expect(resolveDeliver({ kind: 'free', kindDefault, config }).value).toEqual({
    level: 'commit',
    target: 'main',
  });
  const launch = { level: 'pr', target: 'own' } as const;
  expect(resolveDeliver({ kind: 'implement', kindDefault, config, launch })).toEqual({
    value: launch,
    source: 'launch',
  });
  expect(
    codeOf(() => resolveDeliver({ kind: 'implement', launch: { level: 'pr', target: 'main' } })),
  ).toBe('DELIVER_INVALID');
});

test('run pairs: per kind beats default at any level, a model alone keeps the harness below', () => {
  const global = parse({ run: { review: 'claude-code/opus' } });
  const workspace = parse({ run: { default: 'claude-code/haiku' } });
  expect(
    launchRun({
      kind: 'review',
      context: 'cold',
      interface: 'claude-code',
      config: { global, workspace },
    }),
  ).toMatchObject({ model: 'opus', entry: { source: { level: 'global', origin: 'key' } } });
  expect(
    launchRun({
      kind: 'plan',
      context: 'cold',
      interface: 'claude-code',
      config: { global, workspace },
    }),
  ).toMatchObject({ model: 'haiku', entry: { key: 'run.default' } });
  expect(
    launchRun({
      kind: 'review',
      context: 'cold',
      interface: 'claude-code',
      said: { model: 'sonnet' },
      config: { global },
    }),
  ).toMatchObject({
    harness: 'claude-code',
    model: 'sonnet',
    sources: { model: 'launch' },
  });
  expect(
    launchRun({ kind: 'review', context: 'cold', interface: 'rucher', said: { model: 'x' } }),
  ).toMatchObject({ harness: 'claude-code', model: 'x' });
});

test('a kind without its own run pair takes the nearest one it extends, then run.default', () => {
  const global = parse({ run: { default: 'claude-code/haiku', review: 'claude-code/opus' } });
  const workspace = parse({ run: { 'security-review': 'claude-code/sonnet' } });
  const run = (
    kind: string,
    bases: string[],
    config: { global: typeof global; workspace?: typeof workspace },
  ) => launchRun({ kind, bases, context: 'cold', interface: 'claude-code', config });
  expect(run('deep-review', ['security-review', 'review'], { global })).toMatchObject({
    model: 'opus',
    entry: { key: 'run.kinds.review' },
  });
  expect(run('deep-review', ['security-review', 'review'], { global, workspace })).toMatchObject({
    model: 'sonnet',
    entry: { key: 'run.kinds.security-review' },
  });
  expect(run('notes', ['research'], { global })).toMatchObject({
    model: 'haiku',
    entry: { key: 'run.default' },
  });
});

test('the claude-code interface refuses another harness', () => {
  const workspace = parse({ run: { review: 'grok-build/grok-4.7' } });
  expect(() =>
    launchRun({
      kind: 'review',
      context: 'cold',
      interface: 'claude-code',
      config: { workspace },
    }),
  ).toThrow('workspace run.kinds.review asks grok-build/grok-4.7 for review');
  expect(
    launchRun({ kind: 'review', context: 'cold', interface: 'rucher', config: { workspace } }),
  ).toMatchObject({ harness: 'grok-build', model: 'grok-4.7' });
  expect(
    codeOf(() =>
      launchRun({
        kind: 'research',
        context: 'cold',
        interface: 'claude-code',
        said: { harness: 'grok-build' },
      }),
    ),
  ).toBe('HARNESS_UNAVAILABLE');
});

test('a fork and a promotion keep their pair and refuse an override', () => {
  const parent = { harness: 'claude-code' as const, model: 'opus' };
  expect(launchRun({ kind: 'plan', context: 'fork', interface: 'claude-code', parent })).toEqual({
    ...parent,
    sources: { harness: "the session's", model: "the session's", effort: null },
    issues: [],
  });
  expect(
    launchRun({
      kind: 'plan',
      context: 'fork',
      interface: 'claude-code',
      parent,
      said: parent,
    }),
  ).toMatchObject(parent);
  expect(() =>
    launchRun({
      kind: 'plan',
      context: 'fork',
      interface: 'claude-code',
      said: { model: 'haiku' },
    }),
  ).toThrow("A fork keeps the session's harness and model");
  expect(
    codeOf(() =>
      launchRun({
        kind: 'implement',
        context: 'promote',
        interface: 'claude-code',
        parent,
        said: { model: 'haiku' },
      }),
    ),
  ).toBe('RUN_FIXED');
});

test('the global file lives in the user config folder and may be missing', () => {
  const env = userFolder();
  expect(globalConfigPath(env)).toBe(`${env}/config.json`);
  expect(loadGlobalConfig(env).size).toBe(0);
  mkdirSync(dirname(globalConfigPath(env)), { recursive: true });
  writeFileSync(globalConfigPath(env), JSON.stringify({ run: { default: 'claude-code/opus' } }));
  expect(loadGlobalConfig(env).get('run.default')).toEqual({
    harness: 'claude-code',
    model: 'opus',
  });
  writeFileSync(globalConfigPath(env), '{');
  expect(() => loadGlobalConfig(env)).toThrow(`${globalConfigPath(env)}: invalid JSON`);
  writeFileSync(globalConfigPath(env), '{\n  "run": { "default": "claude-code/opus" },\n}\n');
  expect(() => loadGlobalConfig(env)).toThrow('invalid JSON at line 3');
  writeFileSync(globalConfigPath(env), '{ "a": x }\n');
  expect(() => loadGlobalConfig(env)).toThrow('invalid JSON at line 1');
  writeFileSync(globalConfigPath(env), '{ "token": secret-key-not-real }\n');
  try {
    loadGlobalConfig(env);
    expect.unreachable();
  } catch (error) {
    expect(String(error)).toContain('invalid JSON at line 1');
    expect(String(error)).not.toContain('secret-key-not-real');
  }
  writeFileSync(globalConfigPath(env), '');
  expect(() => loadGlobalConfig(env)).toThrow('invalid JSON at line 1');
});

test('sessions.age thresholds must grow, whichever level overrides one of them', () => {
  const broken = resolveConfig({ global: parse({ sessions: { age: { named: { past: 12 } } } }) });
  expect(broken.problems).toEqual(['sessions.age.named: past < dormant < archived is required']);
  const valid = resolveConfig({ global: parse({ sessions: { age: { named: { past: 5 } } } }) });
  expect(valid.problems).toEqual([]);
});

test('effort comes from the pair a kind runs on, else run.effort, else nowhere', () => {
  const run = (kind: string, config: object, bases?: string[]) =>
    launchRun({ kind, bases, context: 'cold', interface: 'claude-code', config });
  expect(run('review', {}).effort).toBeUndefined();

  const global = parse({
    run: {
      effort: 'high',
      review: { model: 'opus', effort: 'low' },
      research: 'claude-code/haiku',
    },
  });
  expect(run('review', { global })).toMatchObject({
    model: 'opus',
    effort: 'low',
    sources: { effort: 'run.kinds.review (global · key)' },
  });
  expect(run('security-review', { global }, ['review'])).toMatchObject({ effort: 'low' });
  expect(run('plan', { global })).toMatchObject({
    effort: 'high',
    sources: { effort: 'run.effort (global · key)' },
  });
  // An entry replaces run.default whole, so it takes the general effort, not the default's.
  const detailed = parse({ run: { default: { model: 'opus', effort: 'max' } } });
  expect(run('research', { global: detailed, workspace: global })).toMatchObject({
    model: 'haiku',
    effort: 'high',
  });
  expect(run('plan', { global: detailed })).toMatchObject({ model: 'opus', effort: 'max' });

  // A level naming only a model keeps the effort below, still signed by who wrote it.
  expect(
    run('review', { global, workspace: parse({ run: { review: { model: 'sonnet' } } }) }),
  ).toMatchObject({
    model: 'sonnet',
    effort: 'low',
    sources: { effort: 'run.kinds.review (global · key)' },
  });
  // A level naming only an effort keeps where the kind runs.
  const only = parse({ run: { default: 'claude-code/opus', review: { effort: 'medium' } } });
  expect(run('review', { global: only })).toMatchObject({ model: 'opus', effort: 'medium' });
  expect(run('security-review', { global: only }, ['review'])).toMatchObject({
    model: 'opus',
    effort: 'medium',
  });
});

test('a profile sets an effort, and another profile drops it', () => {
  const profiles = (name: string) =>
    parse(name === 'deep' ? { run: { default: { model: 'opus', effort: 'xhigh' } } } : {});
  const deep = parse({ autonomy: 'deep' });
  const run = (config: object) =>
    launchRun({ kind: 'plan', context: 'cold', interface: 'claude-code', config });
  expect(run({ workspace: deep, profiles })).toMatchObject({
    effort: 'xhigh',
    sources: { effort: 'run.default (workspace · profile deep)' },
  });
  expect(run({ global: deep, workspace: parse({ autonomy: 'other' }), profiles }).effort).toBe(
    undefined,
  );
});

test('the effort said at launch wins over the step, and both over the config', () => {
  const global = parse({ run: { review: { model: 'opus', effort: 'low' } } });
  const base = {
    kind: 'review',
    context: 'cold' as const,
    interface: 'claude-code',
    config: { global },
  };
  expect(launchRun({ ...base, step: { effort: 'high' } })).toMatchObject({
    effort: 'high',
    sources: { effort: 'step' },
  });
  expect(launchRun({ ...base, step: { effort: 'high' }, said: { effort: 'max' } })).toMatchObject({
    effort: 'max',
    sources: { effort: 'launch' },
  });
  // A fork and a promotion refuse a model, never an effort.
  const parent = { harness: 'claude-code' as const, model: 'opus', effort: 'high' as const };
  for (const context of ['fork', 'promote'] as const) {
    expect(launchRun({ ...base, context, parent })).toMatchObject({ effort: 'high' });
    expect(launchRun({ ...base, context, parent, said: { effort: 'low' } })).toMatchObject({
      model: 'opus',
      effort: 'low',
    });
  }
});

test('new settings keys flatten, and run.allowed is not a kind', () => {
  const source = parse({
    run: { allowed: ['claude-code/opus', { harness: 'grok-build', model: 'grok-4.7' }] },
    harness: { 'grok-build': { enabled: false } },
    context: { harnessMemory: true },
    systemOne: { light: 'harness-small', dictation: 'whisper.cpp' },
  });
  expect(source.get('run.allowed')).toEqual([
    { harness: 'claude-code', model: 'opus' },
    { harness: 'grok-build', model: 'grok-4.7' },
  ]);
  expect(source.has('run.kinds.allowed')).toBe(false);
  expect(source.get('harness.grok-build.enabled')).toBe(false);
  expect(source.get('context.harnessMemory')).toBe(true);
  expect(source.get('systemOne.light')).toBe('harness-small');
  expect(source.get('systemOne.dictation')).toBe('whisper.cpp');
  expect(source.has('harness.claude-code.enabled')).toBe(false);
  expect(codeOf(() => parse({ run: { allowed: 'claude-code/opus' } }))).toBe('CONFIG_INVALID');
  expect(() =>
    workspaceConfig({ name: 'shop', harness: { 'claude-code': { enabled: false } } }, 'shop'),
  ).toThrow('harness is a setting of the global config');
});

test('keys.json sits beside config.json and is not a config key', () => {
  const folder = userFolder();
  expect(keysPath(folder)).toBe(`${folder}/keys.json`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(globalConfigPath(folder), '{}\n');
  writeFileSync(keysPath(folder), `${JSON.stringify({ typesafe: 'secret-value-not-real' })}\n`);
  expect(loadGlobalConfig(folder).has('typesafe')).toBe(false);
  expect(() => parse({ typesafe: 'secret-value-not-real' })).toThrow('unknown key typesafe');
  expect(parseKeys({ typesafe: 'secret-value-not-real' }, 'keys.json').get('typesafe')).toBe(
    'secret-value-not-real',
  );
  expect(() => parseKeys(['secret-value-not-real'], 'keys.json')).toThrow('an object of keys');
  expect(() => parseKeys({ typesafe: '' }, 'keys.json')).toThrow('typesafe is not a key');
});

test('heavy lists the commands that reserve points, each with its own if set', () => {
  const heavy = [{ command: 'pnpm test' }, { command: 'playwright test*', points: 8 }];
  expect(parse({ heavy }).get('heavy')).toEqual(heavy);
  for (const wrong of [[{ command: ' ' }], [{ command: 'a', points: 0 }], ['pnpm test']]) {
    expect(codeOf(() => parse({ heavy: wrong }))).toBe('CONFIG_INVALID');
  }
});
