import { claudeCodeDialect } from '../../harness-claude-code/src/index.ts';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  contextAppend,
  createWorkspace,
  removeWorkspaceRepo,
  repoInstructionFiles,
  repoInstructionsPath,
  type Workspace,
  workspaceContext,
} from '../src/index.ts';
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

test('repo files are native, listed, or skipped when a native one covers the repo', () => {
  const { workspace, api, web } = shop();
  writeFileSync(join(api, 'AGENTS.md'), 'api');
  writeFileSync(join(web, 'AGENTS.md'), 'web');
  mkdirSync(join(web, '.claude'));
  writeFileSync(join(web, '.claude', 'CLAUDE.md'), 'web for Claude');
  const claude = workspaceContext(workspace, {
    nativeFiles: claudeCodeDialect.nativeInstructionFiles,
  });
  expect(claude.repos.map((repo) => repo.own.map((own) => [own.file, own.loading]))).toEqual([
    [['AGENTS.md', 'listed']],
    [
      ['AGENTS.md', 'skipped'],
      [join('.claude', 'CLAUDE.md'), 'native'],
    ],
  ]);
  const none = workspaceContext(workspace, { nativeFiles: [] });
  expect(none.repos.flatMap((repo) => repo.own.map((own) => own.loading))).toEqual([
    'listed',
    'listed',
    'listed',
  ]);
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
      `Instruction files of the repos, not loaded for you: read a repo's before working in it.\n- ${apiName}: ${join(api, 'AGENTS.md')}`,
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
