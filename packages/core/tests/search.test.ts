import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  MEMORY_DB,
  openDatabase,
  SEARCH_TRIGGER_NAMES,
  searchQuery,
} from '../src/index.ts';
import { readClaudeTranscript } from '../../harness-claude-code/src/index.ts';
import { makeClock, SESSION, tempDirectory, testWorkspace, withSession } from './helpers.ts';

function line(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

function prompt(text: unknown, extra: Record<string, unknown> = {}): string {
  return line({
    type: 'user',
    timestamp: '2026-11-29T10:00:00.000Z',
    message: { role: 'user', content: text },
    ...extra,
  });
}

function answer(blocks: unknown[]): string {
  return line({ type: 'assistant', message: { role: 'assistant', content: blocks } });
}

function transcriptAt(path: string, text: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

test('the reader keeps prompts and answers, drops tools, thinking, meta and injected text', () => {
  const path = transcriptAt(
    join(tempDirectory(), 't.jsonl'),
    prompt('How does the cache expire? <system-reminder>secret rules</system-reminder>') +
      answer([
        { type: 'thinking', thinking: 'hidden reasoning' },
        { type: 'text', text: 'It uses a TTL.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'grep ttl' } },
      ]) +
      prompt([{ type: 'tool_result', content: 'tool output noise' }]) +
      prompt('meta words', { isMeta: true }) +
      prompt('side words', { isSidechain: true }) +
      line({ type: 'file-history-snapshot', snapshot: 'file words' }) +
      prompt([{ type: 'text', text: 'And the eviction?' }]),
  );
  const slice = readClaudeTranscript(path, 0, 1024 * 1024);
  expect(slice.chunks.map((chunk) => chunk.text)).toEqual([
    'How does the cache expire?\nIt uses a TTL.',
    'And the eviction?',
  ]);
  expect(slice.chunks[0]?.at).toBe('2026-11-29T10:00:00.000Z');
  expect(slice.nextOffset).toBe(slice.size);
});

test('the reader stops at a line being written and cuts long messages', () => {
  const path = transcriptAt(join(tempDirectory(), 't.jsonl'), prompt('x'.repeat(20_000)));
  appendFileSync(path, '{"type":"user","message":');
  const slice = readClaudeTranscript(path, 0, 1024 * 1024);
  expect(slice.chunks).toHaveLength(1);
  expect(slice.chunks[0]?.text).toHaveLength(8 * 1024);
  expect(slice.nextOffset).toBeLessThan(slice.size);
  expect(readClaudeTranscript(path, slice.nextOffset, 1024 * 1024).chunks).toEqual([]);
});

test('assistant text after a full chunk is indexed in the next chunk', () => {
  const text = 'a'.repeat(8 * 1024);
  const path = transcriptAt(
    join(tempDirectory(), 't.jsonl'),
    prompt('start') +
      answer([{ type: 'text', text }]) +
      answer([{ type: 'text', text }]) +
      answer([{ type: 'text', text: 'still indexed' }]),
  );
  const slice = readClaudeTranscript(path, 0, 1024 * 1024);
  expect(slice.chunks[0]?.text.length).toBeLessThanOrEqual(16 * 1024);
  expect(slice.chunks.some((chunk) => chunk.text.includes('still indexed'))).toBe(true);
  expect(slice.nextOffset).toBe(slice.size);
});

test('the reader skips a line longer than its budget', () => {
  const path = transcriptAt(
    join(tempDirectory(), 't.jsonl'),
    prompt('y'.repeat(5000)) + prompt('after the long line'),
  );
  const first = readClaudeTranscript(path, 0, 100);
  expect(first.chunks).toEqual([]);
  expect(first.nextOffset).toBeGreaterThan(0);
  const second = readClaudeTranscript(path, first.nextOffset, 1024 * 1024);
  expect(second.chunks.map((chunk) => chunk.text)).toEqual(['after the long line']);
});

test('the question never reaches MATCH raw', () => {
  expect(searchQuery('Which session talked about the cache?')).toBe('"cache"*');
  expect(searchQuery('"NEAR( - * OR')).toBe('"near"*');
  expect(searchQuery('?! the')).toBeNull();
  const { carnet } = withSession();
  for (const question of ['"', '*', 'NEAR(', '-x', 'a AND', "l'été"]) {
    expect(() => carnet.search.find(question)).not.toThrow();
  }
});

test('Carnet rows are searchable as soon as they are written, and leave with them', () => {
  const { carnet } = withSession();
  carnet.sessions.name(SESSION, 'shop-cache', 'Réseau and cache layer');
  carnet.agents.start(SESSION, { name: 'ttl', task: 'Plan the eviction policy', kind: 'plan' });
  carnet.questions.add(SESSION, 'ttl', [
    { text: 'Which TTL for sessions?', recommendation: 'Fifteen minutes' },
  ]);
  carnet.events.log(SESSION, { type: 'tested', note: 'redis warmup ok' });
  const find = (question: string) =>
    carnet.search.find(question).sessions.map((match) => match.session.id);
  expect(find('reseau')).toEqual([SESSION]);
  expect(find('eviction')).toEqual([SESSION]);
  expect(find('fifteen')).toEqual([SESSION]);
  expect(find('redis')).toEqual([SESSION]);
  carnet.sessions.name(SESSION, 'shop-cache', 'Other purpose');
  expect(find('reseau')).toEqual([]);
});

test('the workspace bounds the search', () => {
  const root = tempDirectory();
  const db = openDatabase(MEMORY_DB);
  const shop = new Carnet(db, testWorkspace(root, 'shop'), { now: makeClock() });
  const blog = new Carnet(db, testWorkspace(root, 'blog'), { now: makeClock() });
  shop.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  shop.sessions.name(SESSION, 'shop-cache', 'the cache');
  expect(shop.search.find('cache')).toMatchObject({ sessions: [{ session: { id: SESSION } }] });
  expect(blog.search.find('cache')).toEqual({ sessions: [] });
  expect(blog.search.find('cache', { all: true }).sessions).toHaveLength(1);
});

test('a name match stays when raw transcript hits would fill the candidate pool', () => {
  const root = tempDirectory();
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { now: makeClock() });
  const other = '11111111-2222-3333-4444-555555555555';
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.sessions.upsertFromHook({ session_id: other, cwd: root, source: 'startup' });
  const title = `${Array.from({ length: 40 }, (_, index) => `word${index}`).join(' ')} cache`;
  carnet.sessions.name(SESSION, title, 'invoices');
  const insert = carnet.db.prepare(
    `INSERT INTO search_docs (source, key, session, title, body, at)
     VALUES ('transcript', ?, ?, '', 'cache cache cache', ?)`,
  );
  for (let index = 0; index < 3; index += 1) {
    insert.run(`chunk-${index}`, other, '2026-10-31T15:41:00.000Z');
  }
  const found = carnet.search
    .find('cache', { candidates: 3 })
    .sessions.map((match) => match.session.id);
  expect(found).toContain(SESSION);
});

test('ranking prefers the session named after the topic, snippets mark the words', () => {
  const root = tempDirectory();
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { now: makeClock() });
  const other = '11111111-2222-3333-4444-555555555555';
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.sessions.upsertFromHook({ session_id: other, cwd: root, source: 'startup' });
  carnet.sessions.name(SESSION, 'billing', 'invoices, and once the cache');
  carnet.sessions.name(other, 'cache-layer', 'the cache');
  const { sessions } = carnet.search.find('cache');
  expect(sessions.map((match) => match.session.name)).toEqual(['cache-layer', 'billing']);
  expect(sessions[0]?.hits[0]?.snippet).toContain('«cache»');
});

test('a session merge moves the agent documents, a purge deletes them', () => {
  const { carnet, root } = withSession();
  const into = '11111111-2222-3333-4444-555555555555';
  carnet.sessions.upsertFromHook({ session_id: into, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cache-ring', task: 'Plan the cache', kind: 'plan' });
  carnet.sessions.merge(SESSION, into);
  expect(carnet.search.find('cache').sessions.map((match) => match.session.id)).toEqual([into]);
  for (const table of ['agents', 'events', 'table_items']) {
    carnet.db.prepare(`DELETE FROM ${table} WHERE session = ?`).run(into);
  }
  carnet.db.prepare('DELETE FROM sessions WHERE id = ?').run(into);
  const left = carnet.db
    .prepare('SELECT COUNT(*) AS count FROM search_docs WHERE session = ?')
    .get(into) as { count: number };
  expect(left.count).toBe(0);
});

function claudeSession() {
  const made = withSession();
  const env = { CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const project = join(env.CLAUDE_CONFIG_DIR, 'projects', made.root.replace(/[^a-zA-Z0-9]/g, '-'));
  const path = transcriptAt(join(project, `${SESSION}.jsonl`), prompt('Talk about the sharding'));
  return { ...made, env, path };
}

test('a transcript is read incrementally, and again whole once rewritten', () => {
  const { carnet, env, path } = claudeSession();
  carnet.search.index(SESSION, { env });
  expect(carnet.search.find('sharding').sessions).toHaveLength(1);
  appendFileSync(path, prompt('Now the replication'));
  expect(carnet.search.index(SESSION, { env }).read).toBeGreaterThan(0);
  expect(carnet.search.find('replication').sessions).toHaveLength(1);
  expect(carnet.search.index(SESSION, { env }).read).toBe(0);
  writeFileSync(path, prompt('only quorum'));
  carnet.search.index(SESSION, { env });
  expect(carnet.search.find('sharding').sessions).toEqual([]);
  expect(carnet.search.find('quorum').sessions).toHaveLength(1);
  carnet.search.forgetTranscript(SESSION);
  expect(carnet.search.find('quorum').sessions).toEqual([]);
});

test('RUCHER_SEARCH_TRANSCRIPTS=0 keeps transcripts out of the index', () => {
  const { carnet, env } = claudeSession();
  carnet.search.index(SESSION, { env });
  carnet.search.index(SESSION, { env: { ...env, RUCHER_SEARCH_TRANSCRIPTS: '0' } });
  expect(carnet.search.find('sharding').sessions).toEqual([]);
});

test('reports are indexed from their file when it changes, reindex rebuilds everything', () => {
  const { carnet, root } = withSession();
  const report = join(root, 'report.md');
  writeFileSync(report, '# Plan\n\nUse consistent hashing.\n');
  carnet.agents.start(SESSION, { name: 'ring', task: 'Plan the ring', kind: 'plan' });
  carnet.agents.finish(SESSION, 'ring', { reportPath: report, hasQuestions: false });
  carnet.search.index(SESSION);
  expect(carnet.search.find('hashing').sessions[0]?.hits[0]).toMatchObject({
    source: 'report',
    title: 'ring',
  });
  carnet.db.exec('DELETE FROM search_docs');
  expect(carnet.search.find('hashing').sessions).toEqual([]);
  expect(carnet.search.reindex()).toEqual({ sessions: 1 });
  expect(carnet.search.find('hashing').sessions).toHaveLength(1);
  expect(carnet.search.find('ring').sessions).toHaveLength(1);
  rmSync(report);
  carnet.search.index(SESSION);
  expect(carnet.search.find('hashing').sessions).toEqual([]);
});

test('every search trigger exists at the latest schema', () => {
  const db = openDatabase(MEMORY_DB);
  const names = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
  expect(names).toEqual(expect.arrayContaining([...SEARCH_TRIGGER_NAMES]));
});

test('an image block of a prompt reads as an [image] line', () => {
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'AA==' },
  };
  const path = transcriptAt(
    join(tempDirectory(), 't.jsonl'),
    prompt([{ type: 'text', text: 'see this' }, image]) + prompt([image]),
  );
  const slice = readClaudeTranscript(path, 0, 1024 * 1024);
  expect(slice.chunks.map((chunk) => chunk.text)).toEqual(['see this\n[image]', '[image]']);
});
