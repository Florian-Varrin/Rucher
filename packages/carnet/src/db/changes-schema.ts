import {
  AGENT_PARENT,
  AGENT_SESSION,
  AGENT_WORKSPACE,
  V22_CHANGE_SOURCES,
} from './v22-change-sources.ts';
import { V68_CHANGE_SOURCES } from './v68-change-sources.ts';
import { V73_DETACHED_SPECS_CHANGE_SOURCE } from './v73-change-sources.ts';

// Every state change reaches the feed through triggers, so no write site has to remember it.
// No trigger names a column list: an ADD COLUMN leaves them as they are. A migration that rebuilds
// one of these tables drops its triggers: it runs changeTriggers again, on a frozen copy of the
// sources it rebuilt.

export const CHANGE_ENTITIES = [
  'session',
  'agent',
  'table',
  'event',
  'reference',
  'question',
  'finding',
  'discussion',
  'launch_proposal',
  'job',
  'passed_up',
  'step',
  'plan_version',
  'apply',
  'permission',
  'token_limit',
  'spec_folder',
  'raise_proposal',
] as const;

export type ChangeEntity = (typeof CHANGE_ENTITIES)[number];

export interface ChangeSource {
  table: string;
  // A string: the frozen v22 sources still name the note entity of removed tables.
  entity: string;
  id: string;
  session: string;
  workspace: string;
  payload: string;
  // A child row: any write is an update of its parent entity.
  asUpdate?: boolean;
  // A row deleted with its parent: the parent's own delete is the change.
  parent?: string;
  // One change per row of it, as for a row that several sessions hold.
  from?: string;
}

// An open or settled discussion moves the feed even when its agent's status does not.
export const DISCUSSION_CHANGE_SOURCE: ChangeSource = {
  table: 'discussions',
  entity: 'discussion',
  id: '{r}.id',
  session: AGENT_SESSION,
  workspace: AGENT_WORKSPACE,
  payload:
    "json_object('agent', {r}.agent_id, 'item', {r}.item, 'n', {r}.n, 'settled', {r}.settled_at IS NOT NULL)",
  parent: AGENT_PARENT,
};

export const LAUNCH_PROPOSAL_CHANGE_SOURCE: ChangeSource = {
  table: 'launch_proposals',
  entity: 'launch_proposal',
  id: '{r}.id',
  session: '{r}.session',
  workspace: '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)',
  payload: "json_object('status', {r}.status)",
};

export const JOB_CHANGE_SOURCE: ChangeSource = {
  table: 'jobs',
  entity: 'job',
  id: '{r}.id',
  session: '{r}.session',
  workspace: '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)',
  payload: "json_object('state', {r}.state)",
};

export const PASSED_UP_CHANGE_SOURCE: ChangeSource = {
  table: 'passed_up',
  entity: 'passed_up',
  id: '{r}.item',
  session: '{r}.session',
  workspace: '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)',
  payload: 'NULL',
};

// One question, asked in several sessions.
export const RAISE_PROPOSAL_CHANGE_SOURCE: ChangeSource = {
  table: 'raise_proposals',
  entity: 'raise_proposal',
  id: '{r}.id',
  session: 'asked.value',
  workspace: '(SELECT workspace FROM sessions WHERE sessions.id = asked.value)',
  payload: 'NULL',
  from: 'json_each({r}.sessions) AS asked',
};

// Why each other table needs no trigger of its own.
export const UNFED_TABLES: Readonly<Record<string, string>> = {
  agent_lines: 'written by the feed from the changes it reads, and told with them',
  agent_messages: 'held until an agent reads it, and told by the chat events',
  changes: 'the feed itself',
  decisions: 'a journal of judgements, read when asked for',
  discussion_turns: 'marks a place in a transcript, written with its discussion',
  load_commands: 'a journal of the load, read when asked for',
  load_moments: 'a journal of the load, read when asked for',
  load_points: 'a journal of the load, read when asked for',
  load_spare_waits: 'a journal of the load, read when asked for',
  load_wait_steps: 'a journal of the load, read when asked for',
  load_waits: 'a journal of the load, read when asked for',
  machine_limits: 'dates the limit in force, which no view holds',
  main_context: 'what the session is yet to be told, which no view holds',
  message_queue: 'told by the chat events',
  reply_lines: 'told by reply.changed',
  room_queue: 'written with the row of its agent',
  search_docs: 'an index of rows that tell themselves',
  search_sources: 'an index of rows that tell themselves',
  spec_given: 'what a session was last told of its specs',
  spec_indexes: 'a copy of files, read with them',
  spec_reads: 'what a reader was given, read when asked for',
  spec_snapshots: 'a copy of files, read with them',
};

const CHANGE_SOURCES: readonly ChangeSource[] = [
  ...V22_CHANGE_SOURCES.filter((source) => !['note', 'workflow_run'].includes(source.entity)),
  DISCUSSION_CHANGE_SOURCE,
  LAUNCH_PROPOSAL_CHANGE_SOURCE,
  JOB_CHANGE_SOURCE,
  PASSED_UP_CHANGE_SOURCE,
  ...V68_CHANGE_SOURCES,
  RAISE_PROPOSAL_CHANGE_SOURCE,
  V73_DETACHED_SPECS_CHANGE_SOURCE,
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
    const from = source.from ? ` FROM ${fill(source.from)}` : '';
    return `
DROP TRIGGER IF EXISTS ${name};
CREATE TRIGGER ${name} AFTER ${event} ON ${source.table} BEGIN
  INSERT INTO changes (at, workspace, session, entity, id, op, payload)
  SELECT ${NOW}, ${fill(source.workspace)}, ${fill(source.session)}, '${source.entity}',
    CAST(${fill(source.id)} AS TEXT), '${source.asUpdate ? 'update' : op}', ${payload}${from}
  WHERE ${fill(source.parent ?? '1')};
END;`;
  }).join('\n');
}

export function changeTriggers(sources: readonly ChangeSource[]): string {
  return sources.map(sourceTriggers).join('\n');
}

export const CHANGE_TRIGGERS = changeTriggers(CHANGE_SOURCES);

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
