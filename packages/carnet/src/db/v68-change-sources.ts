import type { ChangeSource } from './changes-schema.ts';
import { AGENT_PARENT, AGENT_SESSION, AGENT_WORKSPACE } from './v22-change-sources.ts';

// The sources that joined the feed with schema v68, frozen: its migration installs their triggers.

const SESSION_WORKSPACE = '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)';

const jobSession = (column: string) =>
  `(SELECT ${column} FROM jobs JOIN sessions ON sessions.id = jobs.session WHERE jobs.id = {r}.job)`;

const applySession = (column: string) =>
  `(SELECT ${column} FROM applies p JOIN agents a ON a.id = p.agent_id
    JOIN sessions s ON s.id = a.session WHERE p.id = {r}.apply_id)`;

export const V68_CHANGE_SOURCES: readonly ChangeSource[] = [
  {
    table: 'job_steps',
    entity: 'step',
    id: "{r}.job || ':' || {r}.id",
    session: jobSession('sessions.id'),
    workspace: jobSession('sessions.workspace'),
    payload: "json_object('status', {r}.status)",
    parent: 'EXISTS (SELECT 1 FROM jobs WHERE jobs.id = {r}.job)',
  },
  {
    table: 'plan_versions',
    entity: 'plan_version',
    id: '{r}.id',
    session: AGENT_SESSION,
    workspace: AGENT_WORKSPACE,
    payload: 'NULL',
    parent: AGENT_PARENT,
  },
  {
    table: 'applies',
    entity: 'apply',
    id: '{r}.id',
    session: AGENT_SESSION,
    workspace: AGENT_WORKSPACE,
    payload: "json_object('state', {r}.state)",
    parent: AGENT_PARENT,
  },
  {
    table: 'apply_repos',
    entity: 'apply',
    id: '{r}.apply_id',
    session: applySession('s.id'),
    workspace: applySession('s.workspace'),
    payload: 'NULL',
    asUpdate: true,
    parent: 'EXISTS (SELECT 1 FROM applies WHERE applies.id = {r}.apply_id)',
  },
  {
    // A commit's lock names no apply: its change has no session, and still moves the feed.
    table: 'apply_locks',
    entity: 'apply',
    id: '{r}.repo',
    session: applySession('s.id'),
    workspace: applySession('s.workspace'),
    payload: 'NULL',
    asUpdate: true,
  },
  {
    table: 'permissions',
    entity: 'permission',
    id: '{r}.id',
    session: '{r}.session',
    workspace: SESSION_WORKSPACE,
    payload: 'NULL',
  },
  {
    table: 'token_limits',
    entity: 'token_limit',
    id: '{r}.id',
    session: 'held.value',
    workspace: '(SELECT workspace FROM sessions WHERE sessions.id = held.value)',
    payload: 'NULL',
    from: 'json_each({r}.sessions) AS held',
  },
  {
    table: 'token_holds',
    entity: 'token_limit',
    id: '{r}.subject',
    session: '{r}.session',
    workspace: SESSION_WORKSPACE,
    payload: 'NULL',
    asUpdate: true,
  },
  {
    table: 'spec_folders',
    entity: 'spec_folder',
    id: '{r}.id',
    session: '{r}.session',
    workspace: SESSION_WORKSPACE,
    payload: 'NULL',
  },
];
