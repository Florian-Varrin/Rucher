import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, openCarnet } from '@rucher/carnet';
import type { ArgsDef, CommandDef } from 'citty';
import { expect, test } from 'vite-plus/test';
import {
  type CompletionContext,
  completionConfig,
  splitInlineValues,
  suggestAgents,
  suggestDirectories,
  suggestWorkspaces,
  suggestNotes,
  suggestRepoNames,
  suggestRepos,
  suggestSessions,
  uncompletedArguments,
} from '../src/completion.ts';
import { main } from '../src/main.ts';
import { makeClock, SESSION, tempDirectory } from './helpers.ts';

function collect(suggest: (complete: (value: string, description: string) => void) => void) {
  const values: string[] = [];
  suggest((value) => values.push(value));
  return values;
}

function shopWorkspace() {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const api = tempDirectory('shop-api-');
  const meta = createWorkspace('shop', { env, repos: [api] }).runDirectory;
  const carnet = openCarnet({ cwd: meta, env, now: makeClock() });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: meta, source: 'startup' });
  carnet.sessions.name(SESSION, 'shop-auth', 'Login flow');
  carnet.sessions.upsertFromHook({ session_id: 'b7d2e9c4-0000-4000-8000-000000000000', cwd: meta });
  carnet.sessions.upsertFromHook({ session_id: 'c1a0f3e8-0000-4000-8000-000000000000', cwd: meta });
  carnet.sessions.drop('c1a0f3e8-0000-4000-8000-000000000000');
  carnet.close();
  return { env, meta, api };
}

const context = (cwd: string, env: NodeJS.ProcessEnv, typedWords: string[] = ['']) =>
  ({ cwd, env, typedWords }) satisfies CompletionContext;

test('sessions: names first, then short ids, dropped and already typed ones left out', () => {
  const { env, meta } = shopWorkspace();
  expect(collect((complete) => suggestSessions(context(meta, env), complete))).toEqual([
    'shop-auth',
    'b7d2e9c4',
  ]);
  const merging = context(meta, env, ['sessions', 'merge', 'shop-auth', '']);
  expect(collect((complete) => suggestSessions(merging, complete))).toEqual(['b7d2e9c4']);
});

test('workspaces, repos and directories', () => {
  const { env, meta, api } = shopWorkspace();
  expect(collect((complete) => suggestWorkspaces(context(meta, env), complete))).toEqual(['shop']);
  expect(collect((complete) => suggestRepos(context(meta, env), complete))).toEqual([api]);
  mkdirSync(join(meta, 'web', 'src'), { recursive: true });
  expect(collect((complete) => suggestDirectories(context(meta, env, ['w']), complete))).toEqual([
    'web',
  ]);
  expect(collect((complete) => suggestDirectories(context(meta, env, ['web/']), complete))).toEqual(
    ['web/src'],
  );
});

test('outside a workspace nothing is suggested and nothing throws', () => {
  const env = { RUCHER_HOME: tempDirectory('home-') };
  const outside = tempDirectory('outside-');
  expect(collect((complete) => suggestSessions(context(outside, env), complete))).toEqual([]);
  expect(collect((complete) => suggestRepos(context(outside, env), complete))).toEqual([]);
  expect(collect((complete) => suggestWorkspaces(context(outside, env), complete))).toEqual([]);
});

function twoWorkspaces() {
  const { env, meta, api } = shopWorkspace();
  const blogRepo = tempDirectory('blog-api-');
  const blog = createWorkspace('blog', { env, repos: [blogRepo] }).runDirectory;
  const carnet = openCarnet({ cwd: blog, env });
  const id = 'd4e5f6a7-0000-4000-8000-000000000000';
  carnet.sessions.upsertFromHook({ session_id: id, cwd: blog, source: 'startup' });
  carnet.sessions.name(id, 'blog', 'Same name as its workspace');
  carnet.notes.add({ kind: 'learning', text: 'Feeds are cached' });
  carnet.close();
  return { env, meta, api, blog, blogRepo };
}

test.each([
  [['resume', '--ws', 'blog', ''], ['blog']],
  [['resume', '--ws', 'blog', ''], ['blog']],
  [['sessions', 'merge', 'blog', '--ws', 'blog', ''], []],
])('--ws picks the workspace of the suggested sessions: %j', (typedWords, expected) => {
  const { env } = twoWorkspaces();
  const outside = tempDirectory('outside-');
  expect(
    collect((complete) => suggestSessions(context(outside, env, typedWords), complete)),
  ).toEqual(expected);
});

test('--ws wins over the run directory, and over the workspace a cursor word hints at', () => {
  const { env, meta, blogRepo } = twoWorkspaces();
  const words = ['ws', 'remove', '--ws', 'blog', ''];
  expect(collect((complete) => suggestRepos(context(meta, env, words), complete))).toEqual([
    blogRepo,
  ]);
  const cursorOnWorkspace = ['resume', '--ws', 'blog'];
  expect(
    collect((complete) => suggestSessions(context(meta, env, cursorOnWorkspace), complete)),
  ).toEqual(['shop-auth', 'b7d2e9c4']);
});

test('--ws also scopes notes and repo names, and stops at the passthrough', () => {
  const { env, meta } = twoWorkspaces();
  const outside = tempDirectory('outside-');
  const words = ['notes', 'show', '--ws', 'blog', ''];
  expect(collect((complete) => suggestNotes(context(outside, env, words), complete))).toEqual([
    '1',
  ]);
  expect(collect((complete) => suggestRepoNames(context(outside, env, words), complete))).toEqual(
    expect.arrayContaining([expect.stringMatching(/^blog-api-/)]),
  );
  const passthrough = ['resume', '--', '--ws', 'blog', ''];
  expect(collect((complete) => suggestSessions(context(meta, env, passthrough), complete))).toEqual(
    ['shop-auth', 'b7d2e9c4'],
  );
});

test('an unknown --ws suggests nothing and throws nothing', () => {
  const { env, meta } = twoWorkspaces();
  const words = ['resume', '--ws', 'nope', ''];
  expect(collect((complete) => suggestSessions(context(meta, env, words), complete))).toEqual([]);
  expect(collect((complete) => suggestRepos(context(meta, env, words), complete))).toEqual([]);
  expect(collect((complete) => suggestNotes(context(meta, env, words), complete))).toEqual([]);
});

test('inline values split, except the word under the cursor', () => {
  expect(splitInlineValues(['resume', '--ws=shop', ''])).toEqual(['resume', '--ws', 'shop', '']);
  expect(splitInlineValues(['resume', '--ws=shop', 'x'])).toEqual(['resume', '--ws', 'shop', 'x']);
  expect(splitInlineValues(['resume', '--ws=sh'])).toEqual(['resume', '--ws=sh']);
});

type ConfigNode = {
  subCommands?: Record<string, ConfigNode>;
  args?: Record<string, unknown>;
  options?: Record<string, unknown>;
};

async function argumentPaths(command: CommandDef, path: string[]): Promise<string[]> {
  const resolve = async <T>(value: T | (() => T | Promise<T>)) =>
    typeof value === 'function' ? await (value as () => T | Promise<T>)() : value;
  const args = (await resolve(command.args)) as ArgsDef | undefined;
  const own = Object.entries(args ?? {})
    .filter(([, definition]) => definition.type !== 'boolean')
    .map(([name, definition]) =>
      [...path, definition.type === 'positional' ? name : `--${name}`].join(' '),
    );
  const subCommands = (await resolve(command.subCommands)) ?? {};
  const nested = await Promise.all(
    Object.entries(subCommands)
      .filter(([name]) => !['hook', 'mcp', 'serve', 'complete'].includes(name))
      .map(async ([name, sub]) => argumentPaths(await resolve(sub), [...path, name])),
  );
  return [...own, ...nested.flat()];
}

function handledPaths(node: ConfigNode, path: string[]): string[] {
  return [
    ...Object.keys(node.args ?? {}).map((name) => [...path, name].join(' ')),
    ...Object.keys(node.options ?? {}).map((name) => [...path, `--${name}`].join(' ')),
    ...Object.entries(node.subCommands ?? {}).flatMap(([name, child]) =>
      handledPaths(child, [...path, name]),
    ),
  ];
}

test('every argument of the command tree is completed or explicitly left out', async () => {
  const handled = new Set([...handledPaths(completionConfig, []), ...uncompletedArguments]);
  const missing = (await argumentPaths(main, [])).filter((path) => !handled.has(path));
  expect(missing).toEqual([]);
});

test('report suggests the agents of every open session once, closed ones included', () => {
  const { env, meta } = shopWorkspace();
  const other = 'b7d2e9c4-0000-4000-8000-000000000000';
  const carnet = openCarnet({ cwd: meta, env });
  carnet.agents.start(SESSION, { name: 'cache', task: 'Cache the list', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'research' });
  carnet.agents.close(SESSION, 'auth', { type: 'dropped', note: 'x' });
  carnet.agents.start(other, { name: 'cache', task: 'Other cache', kind: 'plan' });
  carnet.close();
  const words = ['report', ''];
  expect(collect((complete) => suggestAgents(context(meta, env, words), complete)).sort()).toEqual([
    'auth',
    'cache',
  ]);
});

test('rucher mcp runs the Carnet MCP server, rucher serve stays an alias of it', () => {
  const subCommands = main.subCommands as Record<string, unknown>;
  expect(subCommands.mcp).toBeDefined();
  expect(subCommands.serve).toBe(subCommands.mcp);
});
