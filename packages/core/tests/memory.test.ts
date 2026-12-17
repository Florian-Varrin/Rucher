import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  handleSessionStart,
  handleToolUse,
  handleUserPromptSubmit,
  MEMORY_DB,
  memoryMaxCharacters,
  openDatabase,
} from '../src/index.ts';
import { claudeCodeHooks } from '../../harness-claude-code/src/index.ts';
import { tempDirectory, workspaceAt } from './helpers.ts';

const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const FORK = '9f2c6a10-0000-4000-8000-000000000002';

function shop() {
  const root = tempDirectory();
  const api = join(root, 'shop-api');
  const web = join(root, 'shop-web');
  for (const repo of [api, web]) mkdirSync(join(repo, 'src'), { recursive: true });
  const workspace = workspaceAt(root, 'shop', [api, web]);
  const db = openDatabase(MEMORY_DB);
  const carnet = new Carnet(db, workspace, { now: () => new Date('2026-11-03T09:00:00') });
  return { carnet, db, root, api, web };
}

function seed(carnet: Carnet) {
  const general = carnet.notes.add({
    kind: 'decision',
    text: 'auth stays cookie based: partners need cookies',
  });
  const api = carnet.notes.add({
    kind: 'learning',
    text: 'tests need REDIS_URL, even the unit tests',
    repos: ['shop-api'],
  });
  const web = carnet.notes.add({
    kind: 'dead_end',
    text: 'SSR cache per tenant: key too wide, leaks across tenants',
    repos: ['shop-web'],
  });
  return { general: general.note.id, api: api.note.id, web: web.note.id };
}

function start(carnet: Carnet, cwd: string, source: string, session = SESSION) {
  return handleSessionStart(
    carnet,
    { session_id: session, cwd, source },
    { RUCHER_SESSION_ID: session },
  );
}

function toolUse(carnet: Carnet, input: Record<string, unknown>) {
  const payload = claudeCodeHooks.parseToolPayload(
    JSON.stringify({ session_id: SESSION, ...input }),
  );
  return handleToolUse(carnet, payload);
}

test('startup brings the general notes and the notes of the session repo', () => {
  const { carnet, api } = shop();
  const ids = seed(carnet);
  const text = start(carnet, join(api, 'src'), 'startup').additionalContext ?? '';
  expect(text).toContain('Rucher memory of the shop workspace (2 notes, note_list for details):');
  expect(text).toContain(`#${ids.general}`);
  expect(text).toContain(`[shop-api] tests need REDIS_URL`);
  expect(text).not.toContain('SSR cache');
  expect(text.indexOf('Decisions')).toBeLessThan(text.indexOf('Learnings'));
});

test('from the run directory only the general notes come at startup', () => {
  const { carnet, root } = shop();
  seed(carnet);
  const text = start(carnet, root, 'startup').additionalContext ?? '';
  expect(text).toContain('(1 note, note_list for details)');
  expect(text).not.toContain('[shop-');
});

test('only the repos not shown are listed on demand, with their note count', () => {
  const { carnet, root, api } = shop();
  seed(carnet);
  carnet.notes.add({
    kind: 'learning',
    text: 'deploys go through the shared queue',
    repos: ['shop-api'],
  });
  const fromRoot = start(carnet, root, 'startup').additionalContext ?? '';
  expect(fromRoot).toContain('Repo notes on demand (note_list repo): shop-api 2, shop-web 1');
  const fromApi = start(carnet, join(api, 'src'), 'startup', FORK).additionalContext ?? '';
  expect(fromApi).toContain('Repo notes on demand (note_list repo): shop-web 1');
});

test('no index line when every repo note is shown, and the index alone without general notes', () => {
  const { carnet, root, api } = shop();
  carnet.notes.add({ kind: 'learning', text: 'tests need REDIS_URL', repos: ['shop-api'] });
  expect(start(carnet, join(api, 'src'), 'startup').additionalContext).not.toContain('on demand');
  expect(start(carnet, root, 'startup', FORK).additionalContext).toContain(
    'Repo notes on demand (note_list repo): shop-api 1',
  );
});

test('a tool touching a repo injects nothing', () => {
  const { carnet, root, web } = shop();
  seed(carnet);
  start(carnet, root, 'startup');
  expect(
    toolUse(carnet, { cwd: root, tool_name: 'Read', tool_input: { file_path: join(web, 'a.ts') } }),
  ).toBeUndefined();
});

test('each tool points at a path: file_path, path, else the cwd', () => {
  const { root } = shop();
  const payload = (tool: string, input: Record<string, unknown>) =>
    claudeCodeHooks.parseToolPayload(
      JSON.stringify({ session_id: SESSION, cwd: root, tool_name: tool, tool_input: input }),
    ).path;
  expect(payload('Edit', { file_path: '/x/a.ts' })).toBe('/x/a.ts');
  expect(payload('Write', { file_path: '/x/b.ts' })).toBe('/x/b.ts');
  expect(payload('Glob', { pattern: '*.ts', path: '/x' })).toBe('/x');
  expect(payload('Grep', { pattern: 'x' })).toBe(root);
  expect(payload('Bash', { command: 'cd /x && ls' })).toBe(root);
  expect(payload('WebFetch', { url: 'https://example.com' })).toBeUndefined();
});

test('compact brings the start notes back; resume adds only its summary', () => {
  const { carnet, root } = shop();
  seed(carnet);
  const started = start(carnet, root, 'startup');
  const resumed = start(carnet, root, 'resume');
  expect(resumed.contextParts).toHaveLength(1);
  expect(resumed.contextParts[0]).toContain('session_resume_info');
  const compacted = start(carnet, root, 'compact');
  expect(compacted.contextParts).toContain(started.contextParts[0]);
  expect(compacted.contextParts.join('\n')).not.toContain('session_resume_info');
});

test('a fork gets no memory part, and its compaction the start notes', () => {
  const { carnet, root } = shop();
  seed(carnet);
  start(carnet, root, 'startup');
  const fork = handleSessionStart(
    carnet,
    { session_id: FORK, cwd: root, source: 'fork' },
    { RUCHER_SESSION_ID: SESSION },
  );
  expect(fork.contextParts.join('\n')).not.toContain('Rucher memory');
  const compacted = handleSessionStart(
    carnet,
    { session_id: FORK, cwd: root, source: 'compact' },
    { RUCHER_SESSION_ID: SESSION },
  );
  expect(compacted.contextParts.join('\n')).toContain('auth stays cookie based');
});

test('the budget cuts learnings first, lowest weight first, and says how many', () => {
  const { carnet, root } = shop();
  start(carnet, root, 'startup');
  const deadEnd = carnet.notes.add({
    kind: 'dead_end',
    text: 'sessions on Workers: the cold start breaks the SSR cache',
  });
  const kept = carnet.notes.add({
    kind: 'learning',
    text: 'the queue retries failed jobs three times before alerting',
  });
  const cut = carnet.notes.add({
    kind: 'learning',
    text: 'logs rotate daily and keep two weeks of history on disk',
  });
  carnet.notes.cite(kept.note.id, { why: 'checked retries before adding one', session: SESSION });
  const full = start(carnet, root, 'startup').additionalContext ?? '';
  const small =
    handleSessionStart(
      carnet,
      { session_id: SESSION, cwd: root, source: 'clear' },
      { RUCHER_SESSION_ID: SESSION, RUCHER_MEMORY_MAX_CHARACTERS: String(full.length - 20) },
    ).additionalContext ?? '';
  expect(small.length).toBeLessThanOrEqual(full.length - 20);
  expect(small).toContain('(3 notes, 1 left out, note_list for the rest)');
  expect(small).toContain(`#${deadEnd.note.id}`);
  expect(small).toContain(`#${kept.note.id}`);
  expect(small).not.toContain(`#${cut.note.id}`);
});

test('memory budget falls back to 1000 characters', () => {
  expect(memoryMaxCharacters(undefined)).toBe(1000);
  expect(memoryMaxCharacters('0')).toBe(1000);
  expect(memoryMaxCharacters('500')).toBe(500);
});

test('every prompt marks the day as active once', () => {
  const { carnet, db, root } = shop();
  const prompt = { session_id: SESSION, cwd: root };
  handleUserPromptSubmit(carnet, claudeCodeHooks, prompt);
  handleUserPromptSubmit(carnet, claudeCodeHooks, prompt);
  expect(db.prepare('SELECT day FROM active_days').all()).toEqual([{ day: '2026-11-03' }]);
});
