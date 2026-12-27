// Carnet rows reach the search index through triggers, so no write site has to remember it.
// A migration that rebuilds one of these tables drops its triggers: it runs SEARCH_TRIGGERS_V34 again.

interface RowSource {
  source: string;
  table: string;
  key: string;
  session: string;
  agentId: string;
  title: string;
  body: string;
  at: string;
  when: string;
  // An update of any other column leaves the document as it is.
  columns: readonly string[];
}

const ROW_SOURCES: readonly RowSource[] = [
  {
    source: 'session',
    table: 'sessions',
    key: '{r}.id',
    session: '{r}.id',
    agentId: 'NULL',
    title: "COALESCE({r}.name, '')",
    body: "COALESCE(concat_ws(char(10), {r}.purpose, {r}.last_title, {r}.summary), '')",
    at: '{r}.created_at',
    when: 'COALESCE({r}.name, {r}.purpose, {r}.last_title, {r}.summary) IS NOT NULL',
    columns: ['name', 'purpose', 'last_title', 'summary'],
  },
  {
    source: 'agent',
    table: 'agents',
    key: '{r}.id',
    session: '{r}.session',
    agentId: '{r}.id',
    title: '{r}.name',
    body: "COALESCE(concat_ws(char(10), {r}.task, {r}.mission), '')",
    at: '{r}.started_at',
    when: '1',
    columns: ['name', 'task', 'mission'],
  },
  {
    source: 'question',
    table: 'agent_questions',
    key: "{r}.agent_id || ':' || {r}.n",
    session: '(SELECT session FROM agents WHERE agents.id = {r}.agent_id)',
    agentId: '{r}.agent_id',
    title: "'question'",
    body: 'concat_ws(char(10), {r}.text, {r}.context, {r}.recommendation, {r}.answer)',
    at: "COALESCE({r}.answered_at, '')",
    when: '1',
    columns: ['text', 'context', 'recommendation', 'answer'],
  },
  {
    source: 'finding',
    table: 'review_findings',
    key: "{r}.agent_id || ':' || {r}.n",
    session: '(SELECT session FROM agents WHERE agents.id = {r}.agent_id)',
    agentId: '{r}.agent_id',
    title: "'finding'",
    body: 'concat_ws(char(10), {r}.location, {r}.text, {r}.fix, {r}.reason)',
    at: "COALESCE({r}.decided_at, '')",
    when: '1',
    columns: ['location', 'text', 'fix', 'reason'],
  },
  {
    source: 'event',
    table: 'events',
    key: '{r}.id',
    session: '{r}.session',
    agentId: '{r}.agent_id',
    title: "concat_ws(' ', {r}.type, {r}.agent)",
    body: '{r}.note',
    at: '{r}.at',
    when: '{r}.note IS NOT NULL',
    columns: ['session', 'note'],
  },
];

const DOC_COLUMNS = 'source, key, session, agent_id, title, body, at';

function values(row: RowSource, alias: string): string {
  return [
    `'${row.source}'`,
    `CAST(${row.key} AS TEXT)`,
    row.session,
    row.agentId,
    row.title,
    row.body,
    row.at,
  ]
    .join(', ')
    .replaceAll('{r}', alias);
}

function rowTriggers(row: RowSource): string {
  const name = `${row.table}_search`;
  const remove = (alias: string) =>
    `DELETE FROM search_docs WHERE source = '${row.source}' AND key = CAST(${row.key.replaceAll('{r}', alias)} AS TEXT);`;
  const add = `INSERT INTO search_docs (${DOC_COLUMNS}) SELECT ${values(row, 'new')} WHERE ${row.when.replaceAll('{r}', 'new')};`;
  return `
DROP TRIGGER IF EXISTS ${name}_insert;
DROP TRIGGER IF EXISTS ${name}_update;
DROP TRIGGER IF EXISTS ${name}_delete;
CREATE TRIGGER ${name}_insert AFTER INSERT ON ${row.table} BEGIN ${add} END;
CREATE TRIGGER ${name}_update AFTER UPDATE OF ${row.columns.join(', ')} ON ${row.table} BEGIN
  ${remove('old')}
  ${add}
END;
CREATE TRIGGER ${name}_delete AFTER DELETE ON ${row.table} BEGIN ${remove('old')} END;`;
}

// Sessions had a summary column until schema v34.
const ROW_SOURCES_V34: readonly RowSource[] = ROW_SOURCES.map((row) =>
  row.table === 'sessions'
    ? {
        ...row,
        body: "COALESCE(concat_ws(char(10), {r}.purpose, {r}.last_title), '')",
        when: 'COALESCE({r}.name, {r}.purpose, {r}.last_title) IS NOT NULL',
        columns: ['name', 'purpose', 'last_title'],
      }
    : row,
);

function searchTriggers(sources: readonly RowSource[]): string {
  return `
${sources.map(rowTriggers).join('\n')}
-- A session merge moves agents: their questions, findings, reports and events follow.
DROP TRIGGER IF EXISTS agents_search_move;
CREATE TRIGGER agents_search_move AFTER UPDATE OF session ON agents BEGIN
  UPDATE search_docs SET session = new.session WHERE agent_id = new.id;
END;
DROP TRIGGER IF EXISTS sessions_search_forget;
CREATE TRIGGER sessions_search_forget AFTER DELETE ON sessions BEGIN
  DELETE FROM search_docs WHERE session = old.id;
  DELETE FROM search_sources WHERE session = old.id;
END;
`;
}

export const SEARCH_TRIGGERS = searchTriggers(ROW_SOURCES);
export const SEARCH_TRIGGERS_V34 = searchTriggers(ROW_SOURCES_V34);

export const SEARCH_TRIGGER_NAMES: readonly string[] = [
  ...ROW_SOURCES.flatMap((row) =>
    ['insert', 'update', 'delete'].map((event) => `${row.table}_search_${event}`),
  ),
  'agents_search_move',
  'sessions_search_forget',
];

export const ROW_SOURCE_NAMES: readonly string[] = ROW_SOURCES.map((row) => row.source);

// Rebuilds the documents of Carnet rows; transcripts and reports are read from their files.
export const SEARCH_BACKFILL = ROW_SOURCES_V34.map(
  (row) =>
    `DELETE FROM search_docs WHERE source = '${row.source}';
INSERT INTO search_docs (${DOC_COLUMNS}) SELECT ${values(row, row.table)} FROM ${row.table} WHERE ${row.when.replaceAll('{r}', row.table)};`,
).join('\n');

export const SEARCH_TABLES = `
ALTER TABLE sessions ADD COLUMN summary TEXT;

-- No foreign keys: an index row must never make a Carnet write fail. Triggers clean up instead.
CREATE TABLE search_docs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  key TEXT NOT NULL,
  session TEXT,
  agent_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  at TEXT,
  UNIQUE (source, key)
);
CREATE INDEX search_docs_session ON search_docs(session);
CREATE INDEX search_docs_agent ON search_docs(agent_id);
CREATE VIRTUAL TABLE search_index USING fts5(
  title, body, content='search_docs', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER search_docs_insert AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_index (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER search_docs_delete AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_index (search_index, rowid, title, body)
  VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER search_docs_update AFTER UPDATE OF title, body ON search_docs BEGIN
  INSERT INTO search_index (search_index, rowid, title, body)
  VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO search_index (rowid, title, body) VALUES (new.id, new.title, new.body);
END;

-- Files read incrementally: a transcript per session, a report per agent.
CREATE TABLE search_sources (
  key TEXT PRIMARY KEY,
  session TEXT NOT NULL,
  path TEXT NOT NULL,
  offset INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mtime REAL NOT NULL DEFAULT 0,
  indexed INTEGER NOT NULL DEFAULT 0,
  partial INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX search_sources_session ON search_sources(session);
`;
