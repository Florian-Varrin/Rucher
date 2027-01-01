import { claudeCodeDialect } from '../../harness-claude-code/src/index.ts';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  contextAppend,
  createWorkspace,
  deleteInstructionFile,
  globalRulesText,
  listInstructionFiles,
  removeWorkspaceRepo,
  renameInstructionFile,
  repoInstructionFiles,
  repoInstructionsPath,
  saveInstructionFile,
  showInstructionFile,
  type Workspace,
  workspaceContext,
} from '../src/index.ts';
import { grokBuildDialect } from '../../harness-grok-build/src/dialect.ts';
import { tempDirectory, testHome } from './helpers.ts';

function shop(): { workspace: Workspace; env: NodeJS.ProcessEnv; api: string; web: string } {
  const env = testHome();
  const api = tempDirectory('api-');
  const web = tempDirectory('web-');
  const workspace = createWorkspace('shop', { env, repos: [api, web] });
  return { workspace, env, api, web };
}

const names = (workspace: Workspace) => workspace.repos.map((repo) => repo.name);

function writePersonal(workspace: Workspace, repo: string, text: string): void {
  mkdirSync(join(workspace.definition, 'repos'), { recursive: true });
  writeFileSync(repoInstructionsPath(workspace, repo), text);
}

test('the workspace text inlines its definition imports, once', () => {
  const { workspace } = shop();
  writeFileSync(
    join(workspace.definition, 'AGENTS.md'),
    'Shop rules\n@glossary.md\n@/etc/passwd.md\n',
  );
  writeFileSync(join(workspace.definition, 'glossary.md'), 'Cart: a basket\n@deeper.md\n');
  mkdirSync(join(workspace.definition, 'harnesses'));
  writeFileSync(join(workspace.definition, 'harnesses', 'claude-code.md'), 'Claude only\n');
  const context = workspaceContext(workspace, { nativeFiles: [], harness: 'claude-code' });
  expect(context.workspace).toEqual({
    file: 'AGENTS.md',
    text: 'Shop rules\nCart: a basket\n@deeper.md\n@/etc/passwd.md',
  });
  expect(context.harnessNotes).toEqual({
    file: join('harnesses', 'claude-code.md'),
    text: 'Claude only',
  });
  expect(
    workspaceContext(workspace, { nativeFiles: [], workspaceText: false }).workspace,
  ).toBeUndefined();
});

test('each repo gives AGENTS.md, else CLAUDE.md, the same file for every harness', () => {
  const { workspace, api, web } = shop();
  writeFileSync(join(api, 'AGENTS.md'), 'api');
  writeFileSync(join(api, 'CLAUDE.md'), 'api for Claude');
  writeFileSync(join(web, 'CLAUDE.md'), 'web');
  const files = (nativeFiles: readonly string[]) =>
    workspaceContext(workspace, { nativeFiles }).repos.map((repo) =>
      repo.own.map((own) => own.path),
    );
  expect(files(claudeCodeDialect.nativeInstructionFiles)).toEqual([
    [join(api, 'AGENTS.md')],
    [join(web, 'CLAUDE.md')],
  ]);
  expect(files(grokBuildDialect.nativeInstructionFiles)).toEqual(
    files(claudeCodeDialect.nativeInstructionFiles),
  );
});

test('the append puts workspace, then personal per repo, then listed repo files', () => {
  const { workspace, api } = shop();
  const [apiName, webName] = names(workspace);
  writeFileSync(join(workspace.definition, 'AGENTS.md'), 'Shop rules\n');
  writePersonal(workspace, apiName!, 'Run the api tests with REDIS_URL\n');
  writeFileSync(join(api, 'AGENTS.md'), 'api');
  const context = workspaceContext(workspace, { nativeFiles: [] });
  const text = contextAppend(context, { workspace: true, repoFiles: true });
  expect(text).toBe(
    [
      'Instructions of the shop workspace:\n\nShop rules',
      "The human's own instructions per repo, adding to each repo's instruction files:",
      `## Repo ${apiName} (${api})\n\nRun the api tests with REDIS_URL`,
      `Instruction files of the repos: read a repo's before working in it.\n- ${apiName}: ${join(api, 'AGENTS.md')}`,
    ].join('\n\n'),
  );
  expect(text).not.toContain(`Repo ${webName}`);
  expect(contextAppend(context, { workspace: false, repoFiles: false })).not.toContain(
    'Shop rules',
  );
});

test('nothing to say gives an empty append', () => {
  const { workspace } = shop();
  const context = workspaceContext(workspace, {
    nativeFiles: claudeCodeDialect.nativeInstructionFiles,
  });
  expect(contextAppend(context, { workspace: true, repoFiles: true })).toBe('');
});

test('instruction files can be listed, read and saved without writing in a repo', () => {
  const { workspace, env, api } = shop();
  const [apiName] = names(workspace);
  writeFileSync(join(api, 'AGENTS.md'), 'api rules\n');
  mkdirSync(join(env.RUCHER_HOME!, 'config', 'rules'), { recursive: true });
  writeFileSync(join(env.RUCHER_HOME!, 'config', 'rules', 'plan.md'), 'Plan first\n');
  expect(listInstructionFiles(env).files.map((file) => file.id)).toEqual(['rules/plan.md']);
  const listed = listInstructionFiles(env, workspace.name);
  expect(listed.files.map((file) => [file.id, file.editable, file.group])).toEqual([
    ['AGENTS.md', true, 'This workspace'],
    [`repos/${apiName}.md`, true, 'Your notes by repo'],
    [`repos/${names(workspace)[1]}.md`, true, 'Your notes by repo'],
    [`repo:${apiName}`, false, 'Found in the repos'],
  ]);
  const shown = showInstructionFile(env, workspace.name, `repo:${apiName}`);
  expect(shown.text).toBe('api rules\n');
  const saved = saveInstructionFile(env, undefined, 'rules/review.md', 'Review carefully\n');
  expect(saved.exists).toBe(true);
  expect(showInstructionFile(env, undefined, 'rules/review.md').text).toBe('Review carefully\n');
  expect(() => saveInstructionFile(env, workspace.name, `repo:${apiName}`, 'no')).toThrow(
    /never written/,
  );
});

test('a linked rules or repos folder cannot write, rename or delete in a repo', () => {
  const { workspace, env, api } = shop();
  const [apiName] = names(workspace);
  const rules = join(env.RUCHER_HOME!, 'config', 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(api, 'plan.md'), 'repo plan\n');
  writeFileSync(join(api, 'keep.md'), 'keep\n');
  rmSync(rules, { recursive: true });
  symlinkSync(api, rules);
  expect(() => saveInstructionFile(env, undefined, 'rules/plan.md', 'no')).toThrow(
    /Rucher folders/,
  );
  expect(() => renameInstructionFile(env, undefined, 'rules/plan.md', 'rules/review.md')).toThrow(
    /Rucher folders/,
  );
  expect(() => deleteInstructionFile(env, undefined, 'rules/keep.md')).toThrow(/Rucher folders/);
  expect(readFileSync(join(api, 'plan.md'), 'utf8')).toBe('repo plan\n');
  expect(readFileSync(join(api, 'keep.md'), 'utf8')).toBe('keep\n');
  expect(existsSync(join(api, 'review.md'))).toBe(false);
  const repos = join(workspace.definition, 'repos');
  symlinkSync(api, repos);
  expect(() => saveInstructionFile(env, workspace.name, `repos/${apiName}.md`, 'no')).toThrow(
    /Rucher folders/,
  );
  expect(readdirSync(api).sort()).toEqual(['keep.md', 'plan.md']);
  rmSync(repos);
  rmSync(rules);
  mkdirSync(rules);
  symlinkSync(join(api, 'plan.md'), join(rules, 'plan.md'));
  expect(() => saveInstructionFile(env, undefined, 'rules/plan.md', 'no')).toThrow(/link/);
  expect(() => deleteInstructionFile(env, undefined, 'rules/plan.md')).toThrow(/link/);
  expect(readFileSync(join(api, 'plan.md'), 'utf8')).toBe('repo plan\n');
});

test('a linked instruction file can be shown and is not editable', () => {
  const { workspace, env, api } = shop();
  const [apiName] = names(workspace);
  const notes = join(api, 'dotfiles-notes.md');
  writeFileSync(notes, 'from the link\n');
  rmSync(join(workspace.definition, 'AGENTS.md'));
  symlinkSync(notes, join(workspace.definition, 'AGENTS.md'));
  mkdirSync(join(workspace.definition, 'repos'), { recursive: true });
  symlinkSync(notes, repoInstructionsPath(workspace, apiName!));
  const listed = listInstructionFiles(env, workspace.name);
  expect(listed.files.find((file) => file.id === 'AGENTS.md')?.editable).toBe(false);
  expect(listed.files.find((file) => file.id === `repos/${apiName}.md`)?.editable).toBe(false);
  expect(showInstructionFile(env, workspace.name, 'AGENTS.md')).toMatchObject({
    text: 'from the link\n',
    editable: false,
  });
  expect(showInstructionFile(env, workspace.name, `repos/${apiName}.md`).text).toBe(
    'from the link\n',
  );
  expect(() => saveInstructionFile(env, workspace.name, 'AGENTS.md', 'no')).toThrow(/link/);
  expect(readFileSync(notes, 'utf8')).toBe('from the link\n');
});

test('a linked global rule is listed and put in the prompt', () => {
  const { env } = shop();
  const rules = join(env.RUCHER_HOME!, 'config', 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(env.RUCHER_HOME!, 'linked-rule.md'), 'Follow the link\n');
  symlinkSync(join(env.RUCHER_HOME!, 'linked-rule.md'), join(rules, 'plan.md'));
  mkdirSync(join(rules, 'folder.md'));
  expect(listInstructionFiles(env).files.map((file) => file.id)).toEqual(['rules/plan.md']);
  expect(showInstructionFile(env, undefined, 'rules/plan.md').text).toBe('Follow the link\n');
  expect(globalRulesText(env)).toContain('Follow the link');
});

test('a workspace that still has CLAUDE.md shows and saves its instructions', () => {
  const { workspace, env } = shop();
  rmSync(join(workspace.definition, 'AGENTS.md'));
  writeFileSync(join(workspace.definition, 'CLAUDE.md'), 'Legacy rules\n');
  expect(showInstructionFile(env, workspace.name, 'AGENTS.md').text).toBe('Legacy rules\n');
  saveInstructionFile(env, workspace.name, 'AGENTS.md', 'Updated rules\n');
  expect(readFileSync(join(workspace.definition, 'AGENTS.md'), 'utf8')).toBe('Updated rules\n');
  expect(existsSync(join(workspace.definition, 'CLAUDE.md'))).toBe(false);
});

test('listed rule and repo names can be shown and saved', () => {
  const env = testHome();
  const github = join(tempDirectory('repo-'), '.github');
  mkdirSync(github);
  const workspace = createWorkspace('shop', { env, repos: [github] });
  mkdirSync(join(env.RUCHER_HOME!, 'config', 'rules'), { recursive: true });
  writeFileSync(join(env.RUCHER_HOME!, 'config', 'rules', 'my rule.md'), ' spaced \n');
  expect(listInstructionFiles(env).files.map((file) => file.id)).toEqual(['rules/my rule.md']);
  expect(showInstructionFile(env, undefined, 'rules/my rule.md').text).toBe(' spaced \n');
  saveInstructionFile(env, undefined, 'rules/my rule.md', 'edited\n');
  renameInstructionFile(env, undefined, 'rules/my rule.md', 'rules/plan.md');
  expect(showInstructionFile(env, undefined, 'rules/plan.md').text).toBe('edited\n');
  deleteInstructionFile(env, undefined, 'rules/plan.md');
  expect(listInstructionFiles(env, workspace.name).files.map((file) => file.id)).toContain(
    'repos/.github.md',
  );
  saveInstructionFile(env, workspace.name, 'repos/.github.md', 'github notes\n');
  expect(showInstructionFile(env, workspace.name, 'repos/.github.md').text).toBe('github notes\n');
});

test('a removed repo keeps its personal file, shown as orphaned; repos are never written', () => {
  const { workspace, env, api, web } = shop();
  const [apiName, webName] = names(workspace);
  writePersonal(workspace, apiName!, 'mine');
  writePersonal(workspace, webName!, 'mine too');
  chmodSync(api, 0o500);
  try {
    workspaceContext(workspace, { nativeFiles: [] });
  } finally {
    chmodSync(api, 0o700);
  }
  expect(readdirSync(api)).toEqual([]);
  const after = removeWorkspaceRepo('shop', web, env);
  expect(repoInstructionFiles(after).map((file) => [file.repo, file.orphan])).toEqual(
    [
      [apiName, false],
      [webName, true],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
});
