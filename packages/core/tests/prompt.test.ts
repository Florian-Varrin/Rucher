import { CODE_RULES, CORE_RULES, SERVER_RULES } from '@rucher/config';
import { HEAVY_COMMAND_RULE } from '@rucher/render';
import { corePromptPath } from '@rucher/system';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  appendPromptFile,
  assemblePrompt,
  baseRules,
  handleSessionStart,
  invalidConfigNotice,
  RULES_UPDATED_NOTICE,
  rulesVersion,
} from '../src/index.ts';
import { makeCarnet, SESSION, tempDirectory } from './helpers.ts';

function setup() {
  const { carnet, root } = makeCarnet();
  const env = { RUCHER_HOME: tempDirectory('home-') };
  return { carnet, root, env, workspace: carnet.requireWorkspace() };
}

function writeWorkspacePrompt(root: string, text: string): void {
  mkdirSync(join(root, 'definition'), { recursive: true });
  writeFileSync(join(root, 'definition', 'prompt.md'), text);
}

test('the base rules are the core rules unless the config prompt.md replaces them', () => {
  const { env } = setup();
  expect(baseRules(env)).toBe(`${CORE_RULES}\n${CODE_RULES.core}`);
  mkdirSync(join(env.RUCHER_HOME, 'config'), { recursive: true });
  writeFileSync(corePromptPath(env), '- my own rules\n');
  expect(baseRules(env)).toBe('- my own rules');
});

test('a server session gets the server rules, never the config prompt.md', () => {
  const { root, env, workspace } = setup();
  mkdirSync(join(env.RUCHER_HOME, 'config'), { recursive: true });
  writeFileSync(corePromptPath(env), '- my own rules\n');
  writeWorkspacePrompt(root, '- shop-api tests need REDIS_URL\n');
  const session = { id: SESSION, name: 'cache', kind: 'active' as const };
  const server = assemblePrompt(workspace, { ...session, interface: 'rucher' }, env);
  expect(server.text).toContain(SERVER_RULES);
  expect(server.text).toContain(HEAVY_COMMAND_RULE);
  expect(server.text).not.toContain('my own rules');
  expect(server.text).toContain('shop-api tests need REDIS_URL');
  const interactive = assemblePrompt(workspace, { ...session, interface: 'claude-code' }, env);
  expect(interactive.text).toContain('my own rules');
  expect(interactive.text).not.toContain(HEAVY_COMMAND_RULE);
  expect(interactive.version).not.toBe(server.version);
});

test('the prompt puts base rules, workspace rules then the session identity', () => {
  const { root, env, workspace } = setup();
  writeWorkspacePrompt(root, '- shop-api tests need REDIS_URL\n');
  const { text } = assemblePrompt(
    workspace,
    { id: SESSION, name: 'shop-auth', kind: 'active' },
    env,
  );
  const base = text.indexOf(CORE_RULES);
  const extra = text.indexOf('shop-api tests need REDIS_URL');
  const identity = text.indexOf(
    'This is the Rucher session shop-auth (active) of the test-workspace workspace.',
  );
  expect(base).toBeGreaterThan(-1);
  expect(extra).toBeGreaterThan(base);
  expect(identity).toBeGreaterThan(extra);
  const unnamed = assemblePrompt(workspace, { id: SESSION, name: null, kind: 'temp' }, env);
  expect(unnamed.text).toContain('session 0360889d (temp)');
});

test('the version follows the rules, not the session identity', () => {
  const { root, env, workspace } = setup();
  const named = assemblePrompt(workspace, { id: SESSION, name: 'a', kind: 'active' }, env);
  const renamed = assemblePrompt(workspace, { id: SESSION, name: 'b', kind: 'temp' }, env);
  expect(named.version).toMatch(/^[0-9a-f]{12}$/);
  expect(renamed.version).toBe(named.version);
  writeWorkspacePrompt(root, '- one more rule\n');
  expect(rulesVersion(workspace, env)).not.toBe(named.version);
});

test('global rules follow the Rucher rules, and prompt.md still replaces the core rules', () => {
  const { env, workspace } = setup();
  mkdirSync(join(env.RUCHER_HOME, 'config', 'rules'), { recursive: true });
  writeFileSync(join(env.RUCHER_HOME, 'config', 'rules', 'plan.md'), 'Plan before coding\n');
  mkdirSync(join(env.RUCHER_HOME, 'config'), { recursive: true });
  writeFileSync(corePromptPath(env), '- my own rules\n');
  const { text } = assemblePrompt(workspace, { id: SESSION, name: 'a', kind: 'active' }, env);
  expect(text).toContain('my own rules');
  expect(text).toContain('Plan before coding');
  expect(text.indexOf('Plan before coding')).toBeGreaterThan(text.indexOf('my own rules'));
});

test('personal repo instructions follow the rules in the prompt and count in its version', () => {
  const { root, env, workspace } = setup();
  const before = rulesVersion(workspace, env);
  mkdirSync(join(root, 'definition', 'repos'), { recursive: true });
  writeFileSync(join(root, 'definition', 'repos', 'api.md'), 'api tests need REDIS_URL\n');
  const { text } = assemblePrompt(workspace, { id: SESSION, name: 'a', kind: 'active' }, env);
  const rules = text.indexOf(CORE_RULES);
  const repo = text.indexOf(`## Repo api (${join(root, 'api')})\n\napi tests need REDIS_URL`);
  expect(repo).toBeGreaterThan(rules);
  expect(text.indexOf('This is the Rucher session')).toBeGreaterThan(repo);
  expect(rulesVersion(workspace, env)).not.toBe(before);
});

test('the prompt lists each repo instruction file by path', () => {
  const { root, env, workspace } = setup();
  writeFileSync(join(root, 'api', 'AGENTS.md'), 'api rules stay in the repo\n');
  const { text } = assemblePrompt(workspace, { id: SESSION, name: 'a', kind: 'active' }, env);
  expect(text).toContain(`- api: ${join(root, 'api', 'AGENTS.md')}`);
  expect(text).not.toContain('api rules stay in the repo');
});

test('the append file is written per session in the state directory', () => {
  const { env, workspace } = setup();
  const { path, version } = appendPromptFile(
    workspace,
    { id: SESSION, name: 'x', kind: 'active' },
    env,
  );
  expect(path).toBe(join(env.RUCHER_HOME, 'state', 'prompts', `${SESSION}.md`));
  expect(readFileSync(path, 'utf8')).toBe(
    assemblePrompt(workspace, { id: SESSION, name: 'x', kind: 'active' }, env).text,
  );
  expect(version).toBe(rulesVersion(workspace, env));
});

function start(source: string, env: Record<string, string>) {
  const { carnet, root, env: home } = setup();
  const run = (next: string, extra: Record<string, string> = env) =>
    handleSessionStart(
      carnet,
      { session_id: SESSION, cwd: root, source: next },
      { ...home, ...extra },
    );
  return { carnet, home, run, first: run(source) };
}

test('a session started by rucher records its version and gets no warning', () => {
  const { carnet, home, run } = start('clear', { RUCHER_SESSION_ID: SESSION });
  const current = rulesVersion(carnet.requireWorkspace(), home);
  const launched = run('startup', { RUCHER_SESSION_ID: SESSION, RUCHER_PROMPT_VERSION: current });
  expect(launched.session.promptVersion).toBe(current);
  expect(launched.notices).toEqual([]);
  expect(launched.additionalContext).toBeUndefined();
});

test('an ignored workspace config is told at every start, the session still starts', () => {
  const { carnet, home, run } = start('clear', { RUCHER_SESSION_ID: SESSION });
  const current = rulesVersion(carnet.requireWorkspace(), home);
  carnet.requireWorkspace().configProblem = 'workspace.json: atonomy: unknown key';
  const launched = run('startup', { RUCHER_SESSION_ID: SESSION, RUCHER_PROMPT_VERSION: current });
  expect(launched.session.status).toBe('running');
  expect(launched.notices).toEqual([invalidConfigNotice('workspace.json: atonomy: unknown key')]);
});

test('a resume keeps the recorded version and tells when the rules changed since', () => {
  const { run, carnet, home } = start('startup', {
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: 'oldversion00',
  });
  const resumed = run('resume', {});
  expect(resumed.session.promptVersion).toBe('oldversion00');
  expect(resumed.contextParts[0]).toContain('session_resume_info');
  expect(resumed.additionalContext).not.toContain('started without rucher');
  expect(resumed.notices).toEqual([RULES_UPDATED_NOTICE]);
  const current = rulesVersion(carnet.requireWorkspace(), home);
  const relaunched = run('startup', { RUCHER_SESSION_ID: SESSION, RUCHER_PROMPT_VERSION: current });
  expect(relaunched.notices).toEqual([]);
});

test('a compaction or a fork launched by rucher records the version in effect', () => {
  const { run, carnet, home } = start('startup', {});
  const current = rulesVersion(carnet.requireWorkspace(), home);
  const launched = { RUCHER_SESSION_ID: SESSION, RUCHER_PROMPT_VERSION: current };
  const compacted = run('compact', launched);
  expect(compacted.session.promptVersion).toBe(current);
  expect(compacted.additionalContext).toBeUndefined();
  expect(run('fork', launched).session.promptVersion).toBe(current);
});
