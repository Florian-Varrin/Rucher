// Every state change reaches the feed through triggers, so no write site has to remember it.
// No trigger names a column list: an ADD COLUMN leaves them as they are. A migration that rebuilds
// one of these tables drops its triggers: it runs CHANGE_TRIGGERS again.

export const CHANGE_ENTITIES = [
  'session',
  'agent',
  'table',
  'event',
  'reference',
  'workflow_run',
  'note',
  'question',
  'finding',
] as const;

export type ChangeEntity = (typeof CHANGE_ENTITIES)[number];

interface ChangeSource {
  table: string;
  entity: ChangeEntity;
  id: string;
  session: string;
  workspace: string;
  payload: string;
  // A child row: any write is an update of its parent entity.
  asUpdate?: boolean;
  // A row deleted with its parent: the parent's own delete is the change.
  parent?: string;
}

const SESSION_WORKSPACE = '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)';
const AGENT_SESSION = '(SELECT session FROM agents WHERE agents.id = {r}.agent_id)';
const AGENT_WORKSPACE = `(SELECT sessions.workspace FROM agents JOIN sessions ON sessions.id = agents.session
  WHERE agents.id = {r}.agent_id)`;

const sessionScoped = (table: string, entity: ChangeEntity, id: string, payload = 'NULL') => ({
  table,
  entity,
  id,
  session: '{r}.session',
  workspace: SESSION_WORKSPACE,
  payload,
});

const agentScoped = (table: string, entity: ChangeEntity) => ({
  table,
  entity,
  id: "{r}.agent_id || ':' || {r}.n",
  session: AGENT_SESSION,
  workspace: AGENT_WORKSPACE,
  payload: 'NULL',
  parent: 'EXISTS (SELECT 1 FROM agents WHERE agents.id = {r}.agent_id)',
});

const noteChild = (table: string): ChangeSource => ({
  table,
  entity: 'note',
  id: '{r}.note',
  session: '(SELECT session FROM notes WHERE notes.id = {r}.note)',
  workspace: '(SELECT workspace FROM notes WHERE notes.id = {r}.note)',
  payload: 'NULL',
  asUpdate: true,
  parent: 'EXISTS (SELECT 1 FROM notes WHERE notes.id = {r}.note)',
});

const CHANGE_SOURCES: readonly ChangeSource[] = [
  {
    table: 'sessions',
    entity: 'session',
    id: '{r}.id',
    session: '{r}.id',
    workspace: '{r}.workspace',
    payload: 'NULL',
  },
  sessionScoped('agents', 'agent', '{r}.id', "json_object('status', {r}.status)"),
  sessionScoped('table_items', 'table', '{r}.session'),
  sessionScoped('events', 'event', '{r}.id', "json_object('type', {r}.type)"),
  sessionScoped('reference_docs', 'reference', '{r}.id'),
  sessionScoped(
    'workflow_runs',
    'workflow_run',
    '{r}.id',
    "json_object('status', {r}.status, 'step', {r}.step_index)",
  ),
  {
    table: 'notes',
    entity: 'note',
    id: '{r}.id',
    session: '{r}.session',
    workspace: '{r}.workspace',
    payload: 'NULL',
  },
  noteChild('note_repos'),
  noteChild('note_citations'),
  agentScoped('agent_questions', 'question'),
  agentScoped('review_findings', 'finding'),
];

const OPS = [
  { op: 'insert', event: 'INSERT', row: 'new' },
  { op: 'update', event: 'UPDATE', row: 'new' },
  { op: 'delete', event: 'DELETE', row: 'old' },
] as const;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function sourceTriggers(source: ChangeSource): string {
  return OPS.map(({ op, event, row }) => {
    const name = `${source.table}_changes_${op}`;
    const fill = (expression: string) => expression.replaceAll('{r}', row);
    const payload = op === 'delete' ? 'NULL' : fill(source.payload);
    return `
DROP TRIGGER IF EXISTS ${name};
CREATE TRIGGER ${name} AFTER ${event} ON ${source.table} BEGIN
  INSERT INTO changes (at, workspace, session, entity, id, op, payload)
  SELECT ${NOW}, ${fill(source.workspace)}, ${fill(source.session)}, '${source.entity}',
    CAST(${fill(source.id)} AS TEXT), '${source.asUpdate ? 'update' : op}', ${payload}
  WHERE ${fill(source.parent ?? '1')};
END;`;
  }).join('\n');
}

export const CHANGE_TRIGGERS = CHANGE_SOURCES.map(sourceTriggers).join('\n');

export const CHANGE_TRIGGER_NAMES: readonly string[] = CHANGE_SOURCES.flatMap((source) =>
  OPS.map(({ op }) => `${source.table}_changes_${op}`),
);

export const CHANGES_TABLE = `
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  workspace TEXT,
  session TEXT,
  entity TEXT NOT NULL,
  id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
  payload TEXT
);
CREATE INDEX changes_at ON changes(at);
CREATE INDEX changes_workspace_seq ON changes(workspace, seq);
`;
