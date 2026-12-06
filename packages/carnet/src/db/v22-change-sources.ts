import type { ChangeSource } from './changes-schema.ts';

// The feed's sources as of schema v22, frozen: migrations 22 and 23 install their triggers.

const SESSION_WORKSPACE = '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)';
export const AGENT_SESSION = '(SELECT session FROM agents WHERE agents.id = {r}.agent_id)';
export const AGENT_WORKSPACE = `(SELECT sessions.workspace FROM agents JOIN sessions ON sessions.id = agents.session
  WHERE agents.id = {r}.agent_id)`;
export const AGENT_PARENT = 'EXISTS (SELECT 1 FROM agents WHERE agents.id = {r}.agent_id)';

const sessionScoped = (
  table: string,
  entity: ChangeSource['entity'],
  id: string,
  payload = 'NULL',
): ChangeSource => ({
  table,
  entity,
  id,
  session: '{r}.session',
  workspace: SESSION_WORKSPACE,
  payload,
});

const agentScoped = (table: string, entity: ChangeSource['entity']): ChangeSource => ({
  table,
  entity,
  id: "{r}.agent_id || ':' || {r}.n",
  session: AGENT_SESSION,
  workspace: AGENT_WORKSPACE,
  payload: 'NULL',
  parent: AGENT_PARENT,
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

export const V22_CHANGE_SOURCES: readonly ChangeSource[] = [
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
