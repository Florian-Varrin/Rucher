import { RucherError } from '@rucher/protocol';
import type { DatabaseSync } from 'node:sqlite';
import {
  CHANGES_TABLE,
  changeTriggers,
  DISCUSSION_CHANGE_SOURCE,
  JOB_CHANGE_SOURCE,
  LAUNCH_PROPOSAL_CHANGE_SOURCE,
  RAISE_PROPOSAL_CHANGE_SOURCE,
  type ChangeSource,
} from './changes-schema.ts';
import {
  SEARCH_BACKFILL,
  SEARCH_TABLES,
  SEARCH_TRIGGER_NAMES,
  SEARCH_TRIGGERS,
  SEARCH_TRIGGERS_V34,
} from './search-schema.ts';
import { V51_JOB_STEPS } from './v51-job-steps.ts';
import { V56_ORCHESTRATOR } from './v56-orchestrator.ts';
import { V58_NO_RUNS } from './v58-no-runs.ts';
import { V59_TYPED_WORDS } from './v59-typed-words.ts';
import { V63_PERMISSIONS } from './v63-permissions.ts';
import { V68_CHANGE_SOURCES } from './v68-change-sources.ts';
import { V73_DETACHED_SPECS_CHANGE_SOURCE } from './v73-change-sources.ts';
import { V20_KIND_DEFS } from './v20-kind-defs.ts';
import { V22_CHANGE_SOURCES } from './v22-change-sources.ts';

// Before v11, sessions started outside any workspace had none. Those that hold no work go;
// the others stop the migration, since their workspace can't be guessed.
const DISPOSABLE_SESSION = `workspace IS NULL
  AND NOT EXISTS (SELECT 1 FROM agents WHERE agents.session = sessions.id)
  AND NOT EXISTS (
    SELECT 1 FROM events WHERE events.session = sessions.id AND events.type NOT LIKE 'session.%'
  )
  AND NOT EXISTS (SELECT 1 FROM notes WHERE notes.session = sessions.id OR notes.dropped_session = sessions.id)
  AND NOT EXISTS (SELECT 1 FROM note_citations WHERE note_citations.session = sessions.id)
  AND NOT EXISTS (SELECT 1 FROM sessions AS child WHERE child.parent_id = sessions.id)`;

// The launch table's feed source as v35 created it, frozen: v36 renames the table.
const V35_LAUNCH_CARD_CHANGE_SOURCE: ChangeSource = {
  table: 'launch_cards',
  entity: 'launch_card',
  id: '{r}.id',
  session: '{r}.session',
  workspace: '(SELECT workspace FROM sessions WHERE sessions.id = {r}.session)',
  payload: "json_object('status', {r}.status)",
};

const sqlText = (text: string) => `'${text.replaceAll("'", "''")}'`;

// An agent's rows name it; NULL is the session's own. Snapshots are of a folder on disk, whoever
// reads it, and a read keeps the hash of what was read.
const V50_SPECS = `
CREATE TABLE spec_folders (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  index_file TEXT NOT NULL,
  added_at TEXT NOT NULL
);
CREATE UNIQUE INDEX spec_folders_owner
  ON spec_folders(session, COALESCE(agent_id, 0), path, index_file);

CREATE TABLE spec_snapshots (
  id INTEGER PRIMARY KEY,
  folder TEXT NOT NULL,
  index_file TEXT NOT NULL,
  revision TEXT,
  entries TEXT NOT NULL,
  taken_at TEXT NOT NULL
);
CREATE INDEX spec_snapshots_folder ON spec_snapshots(folder, index_file, id);

CREATE TABLE spec_reads (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  index_file TEXT NOT NULL,
  entry TEXT NOT NULL,
  section TEXT,
  revision TEXT,
  hash TEXT NOT NULL,
  read_at TEXT NOT NULL
);
CREATE INDEX spec_reads_reader ON spec_reads(session, agent_id);
`;

const AGENT_COLUMNS = `id, session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from,
  target, blocked_on, sandbox, launch_requested_at, status_since, backend, model, backend_ref,
  kind_def, context, mission, attachments, produced, recommended_then`;

const V30_AGENT_COLUMNS = `id, session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, harness_agent_id, pending_status, done_at, kind, promoted_from,
  target, blocked_on, sandbox, launch_requested_at, status_since, harness, model, harness_ref,
  kind_def, context, mission, attachments, produced, recommended_then, workflow_run, step_index`;

const V20_KIND_DEF = `CASE kind ${Object.entries(V20_KIND_DEFS)
  .map(([kind, definition]) => `WHEN ${sqlText(kind)} THEN ${sqlText(JSON.stringify(definition))}`)
  .join(' ')} END`;

// A job is open while one of its agents is, or a run of it goes on.
function jobStateTrigger(name: string, event: string, jobs: string): string {
  const state = `CASE WHEN EXISTS (SELECT 1 FROM agents WHERE job = jobs.id AND status != 'closed')
    OR EXISTS (SELECT 1 FROM workflow_runs WHERE job = jobs.id AND status IN ('running', 'looping'))
    THEN 'open' ELSE 'closed' END`;
  return `CREATE TRIGGER ${name} AFTER ${event} BEGIN
  UPDATE jobs SET state = ${state}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id IN (${jobs}) AND state != ${state};
END;`;
}

// A running run is not alive just because it still says so: archive, a workspace removal or a
// merge collision closed its agents and left the run. A spawn can still start the next step.
const LEAVE_DEAD_RUNS = `
UPDATE workflow_runs SET status = 'left'
WHERE status IN ('running', 'looping')
AND (
  session IN (SELECT id FROM sessions WHERE archived_at IS NOT NULL)
  OR (
    agent_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM agents WHERE agents.id = workflow_runs.agent_id AND agents.status = 'closed'
    )
    AND NOT COALESCE((
      step_index < json_array_length(json_extract(snapshot, '$.steps')) - 1
      AND (
        json_extract(snapshot, '$.steps[' || step_index || '].then') LIKE 'spawn %'
        OR (
          json_extract(snapshot, '$.steps[' || step_index || '].then') IS NULL
          AND COALESCE(
            json_extract(snapshot, '$.steps[' || (step_index + 1) || '].via'),
            'spawn'
          ) = 'spawn'
        )
      )
    ), 0)
  )
);
`;

// Rewrites one word of a stored JSON list, keeping its order.
const renameInList = (column: string, path: string, to: string) =>
  `json_set(${column}, '${path}', json((SELECT json_group_array(
  CASE value WHEN 'worktree' THEN '${to}' ELSE value END) FROM json_each(${column}, '${path}'))))`;

// Access, deliver level and deliverable lose the code domain's word: the columns that keep them,
// and what a kind, a launch proposal or a pending line stored as JSON.
const V48_ISOLATED = `
ALTER TABLE agents RENAME COLUMN worktree TO isolated_space;
ALTER TABLE agents ADD COLUMN provider_data TEXT;
UPDATE agents SET provider_data = json_object('baseCommit', base_commit)
WHERE base_commit IS NOT NULL;
ALTER TABLE agents DROP COLUMN base_commit;

UPDATE agents SET kind_def = ${renameInList('kind_def', '$.access', 'isolated')}
WHERE json_type(kind_def, '$.access') = 'array';
UPDATE agents SET kind_def = ${renameInList('kind_def', '$.produces', 'changes')}
WHERE json_type(kind_def, '$.produces') = 'array';
UPDATE agents SET kind_def = ${renameInList('kind_def', '$.produces.declared', 'changes')}
WHERE json_type(kind_def, '$.produces.declared') = 'array';
UPDATE agents SET kind_def = json_set(kind_def, '$.deliver.level', 'isolated')
WHERE json_extract(kind_def, '$.deliver.level') = 'worktree';
-- The free contract names the deliverables an agent may declare.
UPDATE agents SET kind_def = json_set(kind_def, '$.contract',
  replace(json_extract(kind_def, '$.contract'), '\`findings\`, \`worktree\`', '\`findings\`, \`changes\`'))
WHERE instr(json_extract(kind_def, '$.contract'), '\`findings\`, \`worktree\`') > 0;
UPDATE agents SET produced = (SELECT json_group_array(
  CASE value WHEN 'worktree' THEN 'changes' ELSE value END) FROM json_each(agents.produced))
WHERE instr(produced, '"worktree"') > 0;

UPDATE launch_proposals SET fields = json_set(fields, '$.deliver', 'isolated')
WHERE json_extract(fields, '$.deliver') = 'worktree';
UPDATE launch_proposals SET fields = json_set(fields, '$.deliver.level', 'isolated')
WHERE json_type(fields, '$.deliver') = 'object'
  AND json_extract(fields, '$.deliver.level') = 'worktree';

UPDATE main_context SET data = ${renameInList('data', '$.produced', 'changes')}
WHERE kind = 'agent.ended' AND json_type(data, '$.produced') = 'array';
`;

// The applies of the server: queue and stack are `applies` rows by state, a lock row per repo.
const V49_APPLIES = `
CREATE TABLE applies (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  request INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'queued', 'applying', 'blocked', 'sent-back', 'applied', 'committed', 'unapplied', 'cancelled')),
  flags TEXT,
  blocked TEXT,
  stack_order INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX applies_agent ON applies(agent_id);
CREATE UNIQUE INDEX applies_waiting ON applies(agent_id)
  WHERE state IN ('queued', 'applying', 'blocked', 'sent-back');
CREATE TABLE apply_repos (
  apply_id INTEGER NOT NULL REFERENCES applies(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  files TEXT,
  provider_data TEXT,
  PRIMARY KEY (apply_id, repo)
);
CREATE INDEX apply_repos_repo ON apply_repos(repo);
CREATE TABLE apply_locks (
  repo TEXT PRIMARY KEY,
  operation TEXT NOT NULL CHECK (operation IN ('apply', 'unapply', 'commit')),
  apply_id INTEGER REFERENCES applies(id) ON DELETE CASCADE,
  taken_at TEXT NOT NULL,
  writing_at TEXT,
  provider_data TEXT
);
`;

export const migrations: readonly string[] = [
  `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE,
  purpose TEXT,
  status TEXT NOT NULL DEFAULT 'temporary'
    CHECK (status IN ('temporary', 'active', 'dropped')),
  cwd TEXT,
  repo TEXT,
  claude_pid INTEGER,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL
);

CREATE TABLE agents (
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'commit', 'branch', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session, name)
);

CREATE TABLE table_items (
  session TEXT PRIMARY KEY REFERENCES sessions(id),
  text TEXT NOT NULL,
  status TEXT,
  main_working INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  at TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('started', 'finished', 'answered', 'applied', 'tested', 'committed', 'dropped')),
  agent TEXT,
  commit_sha TEXT,
  link TEXT,
  note TEXT
);

CREATE INDEX events_session_at ON events(session, at);
CREATE INDEX agents_session_status ON agents(session, status);
`,
  `
ALTER TABLE agents ADD COLUMN claude_agent_id TEXT;
`,
  `
ALTER TABLE sessions ADD COLUMN hooked_at TEXT;
CREATE INDEX sessions_claude_pid ON sessions(claude_pid, hooked_at);
`,
  `
ALTER TABLE agents ADD COLUMN pending_status TEXT;
ALTER TABLE agents ADD COLUMN done_at TEXT;
`,
  `
UPDATE sessions SET status = 'active' WHERE status = 'paused';
`,
  `
ALTER TABLE sessions RENAME COLUMN claude_pid TO host_pid;
ALTER TABLE sessions ADD COLUMN host TEXT NOT NULL DEFAULT 'claude-code';
ALTER TABLE agents RENAME COLUMN claude_agent_id TO host_agent_id;
DROP INDEX sessions_claude_pid;
CREATE INDEX sessions_host_pid ON sessions(host, host_pid, hooked_at);
`,
  `
CREATE TABLE sessions_new (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE,
  purpose TEXT,
  kind TEXT NOT NULL DEFAULT 'temp' CHECK (kind IN ('active', 'temp')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'archived')),
  cwd TEXT,
  repo TEXT,
  host TEXT NOT NULL DEFAULT 'claude-code',
  host_pid INTEGER,
  hooked_at TEXT,
  last_title TEXT,
  parent_id TEXT REFERENCES sessions(id),
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK (kind = 'temp' OR name IS NOT NULL)
);
INSERT INTO sessions_new (id, name, purpose, kind, status, cwd, repo, host, host_pid, hooked_at,
  last_title, created_at, last_active_at)
SELECT id, name, purpose,
  CASE WHEN status = 'active' AND name IS NOT NULL THEN 'active'
       WHEN status = 'dropped' AND name IS NOT NULL THEN 'active'
       ELSE 'temp' END,
  CASE WHEN status = 'dropped' THEN 'archived' ELSE 'idle' END,
  cwd, repo, host, host_pid, hooked_at, name, created_at, last_active_at
FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_host_pid ON sessions(host, host_pid, hooked_at);

CREATE TABLE events_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  at TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('started', 'finished', 'answered', 'applied', 'tested', 'committed', 'dropped',
      'session.started', 'session.resumed', 'session.ended', 'session.forked')),
  agent TEXT,
  commit_sha TEXT,
  link TEXT,
  note TEXT
);
INSERT INTO events_new SELECT id, session, at, type, agent, commit_sha, link, note FROM events;
DROP TABLE events;
ALTER TABLE events_new RENAME TO events;
CREATE INDEX events_session_at ON events(session, at);
`,
  `
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('learning', 'dead_end', 'decision')),
  text TEXT NOT NULL,
  session TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  agent TEXT,
  similar_notes TEXT,
  created_at TEXT NOT NULL,
  dropped_at TEXT,
  dropped_reason TEXT,
  dropped_session TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  replaced_by INTEGER REFERENCES notes(id)
);

CREATE INDEX notes_active ON notes(dropped_at, kind);
CREATE INDEX notes_session ON notes(session);

CREATE TABLE note_repos (
  note INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  PRIMARY KEY (note, repo)
);

CREATE INDEX note_repos_repo ON note_repos(repo);

CREATE TABLE note_citations (
  id INTEGER PRIMARY KEY,
  note INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  session TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  agent TEXT,
  why TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX note_citations_note_at ON note_citations(note, at);
CREATE INDEX note_citations_session ON note_citations(session);

CREATE TABLE active_days (
  day TEXT PRIMARY KEY
);

CREATE TABLE session_repos (
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  injected_at TEXT NOT NULL,
  PRIMARY KEY (session, repo)
);
`,
  // Rows from before v9 get the placeholder group '' until the move to one database assigns them.
  `
CREATE TABLE sessions_new (
  id TEXT PRIMARY KEY,
  group_name TEXT,
  name TEXT,
  purpose TEXT,
  kind TEXT NOT NULL DEFAULT 'temp' CHECK (kind IN ('active', 'temp')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'archived')),
  cwd TEXT,
  repo TEXT,
  host TEXT NOT NULL DEFAULT 'claude-code',
  host_pid INTEGER,
  hooked_at TEXT,
  last_title TEXT,
  parent_id TEXT REFERENCES sessions(id),
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK (kind = 'temp' OR name IS NOT NULL)
);
INSERT INTO sessions_new (id, group_name, name, purpose, kind, status, cwd, repo, host, host_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at)
SELECT id, '', name, purpose, kind, status, cwd, repo, host, host_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at
FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_host_pid ON sessions(host, host_pid, hooked_at);
CREATE INDEX sessions_group_status ON sessions(group_name, status, last_active_at);
CREATE UNIQUE INDEX sessions_group_name ON sessions(group_name, name)
  WHERE group_name IS NOT NULL AND name IS NOT NULL;
CREATE UNIQUE INDEX sessions_free_name ON sessions(name)
  WHERE group_name IS NULL AND name IS NOT NULL;

ALTER TABLE notes ADD COLUMN group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
UPDATE notes SET number = id;
DROP INDEX notes_active;
CREATE INDEX notes_active ON notes(group_name, dropped_at, kind);
CREATE UNIQUE INDEX notes_group_number ON notes(group_name, number);

CREATE TABLE active_days_new (
  group_name TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (group_name, day)
);
INSERT INTO active_days_new (group_name, day) SELECT '', day FROM active_days;
DROP TABLE active_days;
ALTER TABLE active_days_new RENAME TO active_days;
`,
  `
ALTER TABLE sessions RENAME COLUMN group_name TO workspace;
ALTER TABLE notes RENAME COLUMN group_name TO workspace;
ALTER TABLE active_days RENAME COLUMN group_name TO workspace;
DROP INDEX sessions_group_status;
DROP INDEX sessions_group_name;
DROP INDEX notes_group_number;
CREATE INDEX sessions_workspace_status ON sessions(workspace, status, last_active_at);
CREATE UNIQUE INDEX sessions_workspace_name ON sessions(workspace, name)
  WHERE workspace IS NOT NULL AND name IS NOT NULL;
CREATE UNIQUE INDEX notes_workspace_number ON notes(workspace, number);
`,
  `
DELETE FROM events WHERE session IN (SELECT id FROM sessions WHERE ${DISPOSABLE_SESSION});
DELETE FROM table_items WHERE session IN (SELECT id FROM sessions WHERE ${DISPOSABLE_SESSION});
DELETE FROM session_repos WHERE session IN (SELECT id FROM sessions WHERE ${DISPOSABLE_SESSION});
DELETE FROM sessions WHERE ${DISPOSABLE_SESSION};

CREATE TABLE sessions_new (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  name TEXT,
  purpose TEXT,
  kind TEXT NOT NULL DEFAULT 'temp' CHECK (kind IN ('active', 'temp')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'archived')),
  cwd TEXT,
  repo TEXT,
  host TEXT NOT NULL DEFAULT 'claude-code',
  host_pid INTEGER,
  hooked_at TEXT,
  last_title TEXT,
  parent_id TEXT REFERENCES sessions(id),
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  ended_at TEXT,
  turn TEXT CHECK (turn IN ('working', 'waiting', 'failed')),
  turn_started_at TEXT,
  CHECK (kind = 'temp' OR name IS NOT NULL)
);
INSERT INTO sessions_new (id, workspace, name, purpose, kind, status, cwd, repo, host, host_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at)
SELECT id, workspace, name, purpose, kind, status, cwd, repo, host, host_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at
FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_host_pid ON sessions(host, host_pid, hooked_at);
CREATE INDEX sessions_workspace_status ON sessions(workspace, status, last_active_at);
CREATE UNIQUE INDEX sessions_workspace_name ON sessions(workspace, name) WHERE name IS NOT NULL;

ALTER TABLE table_items DROP COLUMN main_working;

ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'analyze'
  CHECK (kind IN ('research', 'analyze', 'implement', 'review'));
ALTER TABLE agents ADD COLUMN promoted_from TEXT
  CHECK (promoted_from IN ('research', 'analyze', 'implement', 'review'));
ALTER TABLE agents ADD COLUMN target TEXT;
-- Older agents waiting on code steps, or given a worktree, wrote code.
UPDATE agents SET kind = 'implement'
WHERE (status IN ('apply', 'test', 'commit')) OR worktree IS NOT NULL;

CREATE TABLE agent_questions (
  session TEXT NOT NULL,
  agent TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 1),
  text TEXT NOT NULL,
  context TEXT,
  recommendation TEXT NOT NULL,
  alternatives TEXT NOT NULL DEFAULT '[]',
  answer TEXT,
  answered_at TEXT,
  PRIMARY KEY (session, agent, n),
  FOREIGN KEY (session, agent) REFERENCES agents(session, name) ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TABLE review_findings (
  session TEXT NOT NULL,
  agent TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 1),
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'to_fix', 'suggestion')),
  location TEXT,
  text TEXT NOT NULL,
  fix TEXT,
  decision TEXT CHECK (decision IN ('sent', 'fixed', 'ignored')),
  reason TEXT,
  decided_at TEXT,
  PRIMARY KEY (session, agent, n),
  FOREIGN KEY (session, agent) REFERENCES agents(session, name) ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TABLE events_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  at TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('started', 'finished', 'answered', 'applied', 'tested', 'committed', 'dropped',
      'injected', 'promoted', 'triaged',
      'session.started', 'session.resumed', 'session.ended', 'session.forked')),
  agent TEXT,
  commit_sha TEXT,
  link TEXT,
  note TEXT
);
INSERT INTO events_new SELECT id, session, at, type, agent, commit_sha, link, note FROM events;
DROP TABLE events;
ALTER TABLE events_new RENAME TO events;
CREATE INDEX events_session_at ON events(session, at);
`,
  `
-- Testing and committing are one human step, and no step ever led to branch.
UPDATE agents SET status = 'test' WHERE status IN ('commit', 'branch');
UPDATE agents SET pending_status = 'test' WHERE pending_status IN ('commit', 'branch');
UPDATE table_items SET status = 'test' WHERE status IN ('commit', 'branch');
CREATE TABLE agents_new (
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  host_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT NOT NULL DEFAULT 'analyze'
    CHECK (kind IN ('research', 'analyze', 'implement', 'review')),
  promoted_from TEXT CHECK (promoted_from IN ('research', 'analyze', 'implement', 'review')),
  target TEXT,
  blocked_on TEXT,
  PRIMARY KEY (session, name)
);
INSERT INTO agents_new (session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from, target)
SELECT session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from, target
FROM agents;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;
CREATE INDEX agents_session_status ON agents(session, status);
-- The CLI and the plugin update separately; the pane warns when the hooks lag behind.
ALTER TABLE sessions ADD COLUMN plugin_version TEXT;
`,
  `
-- A research or analyze agent's throwaway folder under the run directory, writable through the guard.
ALTER TABLE agents ADD COLUMN sandbox TEXT;
`,
  `
-- The analyze kind is now plan. launch_requested_at marks the Agent call that launches an agent,
-- so the next subagent pairs with it rather than with an older registered one.
CREATE TABLE agents_new (
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  host_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('research', 'plan', 'implement', 'review')),
  promoted_from TEXT CHECK (promoted_from IN ('research', 'plan', 'implement', 'review')),
  target TEXT,
  blocked_on TEXT,
  sandbox TEXT,
  launch_requested_at TEXT,
  PRIMARY KEY (session, name)
);
INSERT INTO agents_new (session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from,
  target, blocked_on, sandbox)
SELECT session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at,
  CASE kind WHEN 'analyze' THEN 'plan' ELSE kind END,
  CASE promoted_from WHEN 'analyze' THEN 'plan' ELSE promoted_from END,
  target, blocked_on, sandbox
FROM agents;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;
CREATE INDEX agents_session_status ON agents(session, status);
`,
  `
-- When the status last changed; rows from before it start from their last update.
ALTER TABLE agents ADD COLUMN status_since TEXT;
UPDATE agents SET status_since = updated_at;
`,
  `
-- 'fix': the human chose to fix the finding, its route comes in a second pass.
CREATE TABLE review_findings_new (
  session TEXT NOT NULL,
  agent TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 1),
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'to_fix', 'suggestion')),
  location TEXT,
  text TEXT NOT NULL,
  fix TEXT,
  decision TEXT CHECK (decision IN ('fix', 'sent', 'fixed', 'ignored')),
  reason TEXT,
  decided_at TEXT,
  PRIMARY KEY (session, agent, n),
  FOREIGN KEY (session, agent) REFERENCES agents(session, name) ON UPDATE CASCADE ON DELETE CASCADE
);
INSERT INTO review_findings_new (session, agent, n, severity, location, text, fix, decision,
  reason, decided_at)
SELECT session, agent, n, severity, location, text, fix, decision, reason, decided_at
FROM review_findings;
DROP TABLE review_findings;
ALTER TABLE review_findings_new RENAME TO review_findings;
`,
  `
-- Agents get an id: a closed agent keeps its row, questions, findings and events when its name is
-- reused, and a name is unique among open agents only. Kinds, decisions and event types are
-- checked in code, so adding one needs no rebuild.
CREATE TABLE agents_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  host_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT NOT NULL,
  promoted_from TEXT,
  target TEXT,
  blocked_on TEXT,
  sandbox TEXT,
  launch_requested_at TEXT,
  status_since TEXT,
  backend TEXT,
  model TEXT,
  backend_ref TEXT,
  kind_def TEXT,
  context TEXT CHECK (context IN ('fork', 'cold')),
  mission TEXT,
  attachments TEXT,
  produced TEXT,
  recommended_then TEXT
);
-- A research agent could have been a fork or a cold one: nothing recorded which.
INSERT INTO agents_new (session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from,
  target, blocked_on, sandbox, launch_requested_at, status_since, backend, context)
SELECT session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind, promoted_from,
  target, blocked_on, sandbox, launch_requested_at, status_since, 'claude',
  CASE kind WHEN 'review' THEN 'cold' WHEN 'research' THEN NULL ELSE 'fork' END
FROM agents ORDER BY started_at, rowid;

CREATE TABLE agent_questions_new (
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  text TEXT NOT NULL,
  context TEXT,
  recommendation TEXT NOT NULL,
  alternatives TEXT NOT NULL DEFAULT '[]',
  answer TEXT,
  answered_at TEXT,
  PRIMARY KEY (agent_id, n)
);
INSERT INTO agent_questions_new (agent_id, n, text, context, recommendation, alternatives,
  answer, answered_at)
SELECT agents_new.id, q.n, q.text, q.context, q.recommendation, q.alternatives, q.answer,
  q.answered_at
FROM agent_questions q JOIN agents_new ON agents_new.session = q.session AND agents_new.name = q.agent;

CREATE TABLE review_findings_new (
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'to_fix', 'suggestion')),
  location TEXT,
  text TEXT NOT NULL,
  fix TEXT,
  decision TEXT,
  reason TEXT,
  decided_at TEXT,
  route TEXT,
  spawn_name TEXT,
  spawn_kind TEXT,
  spawned_agent INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  delivered_at TEXT,
  PRIMARY KEY (agent_id, n)
);
INSERT INTO review_findings_new (agent_id, n, severity, location, text, fix, decision, reason,
  decided_at)
SELECT agents_new.id, f.n, f.severity, f.location, f.text, f.fix, f.decision, f.reason,
  f.decided_at
FROM review_findings f JOIN agents_new ON agents_new.session = f.session AND agents_new.name = f.agent;

-- An event older than its agent's row belonged to an earlier agent of that name, deleted when the
-- name was reused: it keeps only the name.
CREATE TABLE events_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  agent TEXT,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  commit_sha TEXT,
  link TEXT,
  note TEXT,
  payload TEXT
);
INSERT INTO events_new (id, session, at, type, agent, agent_id, commit_sha, link, note)
SELECT id, session, at, type, agent,
  (SELECT agents_new.id FROM agents_new
   WHERE agents_new.session = events.session AND agents_new.name = events.agent
     AND agents_new.started_at <= events.at),
  commit_sha, link, note
FROM events;

DROP TABLE agent_questions;
DROP TABLE review_findings;
DROP TABLE events;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;
ALTER TABLE agent_questions_new RENAME TO agent_questions;
ALTER TABLE review_findings_new RENAME TO review_findings;
ALTER TABLE events_new RENAME TO events;
CREATE UNIQUE INDEX agents_open_name ON agents(session, name) WHERE status != 'closed';
CREATE INDEX agents_session_status ON agents(session, status);
CREATE INDEX agents_session_name ON agents(session, name, id);
CREATE INDEX agents_host_agent_id ON agents(session, host_agent_id);
CREATE INDEX events_session_at ON events(session, at);
CREATE INDEX events_agent_id ON events(agent_id);

ALTER TABLE sessions ADD COLUMN backend TEXT;
ALTER TABLE sessions ADD COLUMN model TEXT;
ALTER TABLE sessions ADD COLUMN backend_ref TEXT;
ALTER TABLE sessions ADD COLUMN profile TEXT;
ALTER TABLE sessions ADD COLUMN profile_def TEXT;
UPDATE sessions SET backend = 'claude' WHERE host = 'claude-code';
`,
  `${SEARCH_TABLES}
${SEARCH_TRIGGERS}
${SEARCH_BACKFILL}`,
  // `references` is an SQL keyword. An agent's own documents are scope 'agent' rows that its
  // attachments point to; session documents go into every brief of the session.
  `
CREATE TABLE reference_docs (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('session', 'agent')),
  path TEXT NOT NULL,
  title TEXT,
  added_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE UNIQUE INDEX reference_docs_session_path ON reference_docs(session, path)
  WHERE scope = 'session' AND removed_at IS NULL;
CREATE INDEX reference_docs_session ON reference_docs(session);
`,
  // Every agent keeps the definition of its kind it runs under, so kind_def becomes NOT NULL.
  `
${SEARCH_TRIGGER_NAMES.map((name) => `DROP TRIGGER IF EXISTS ${name};`).join('\n')}
CREATE TABLE agents_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  host_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT NOT NULL,
  promoted_from TEXT,
  target TEXT,
  blocked_on TEXT,
  sandbox TEXT,
  launch_requested_at TEXT,
  status_since TEXT,
  backend TEXT,
  model TEXT,
  backend_ref TEXT,
  kind_def TEXT NOT NULL,
  context TEXT CHECK (context IN ('fork', 'cold')),
  mission TEXT,
  attachments TEXT,
  produced TEXT,
  recommended_then TEXT
);
INSERT INTO agents_new (${AGENT_COLUMNS})
SELECT ${AGENT_COLUMNS.replace('kind_def', `COALESCE(kind_def, ${V20_KIND_DEF})`)}
FROM agents;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;
CREATE UNIQUE INDEX agents_open_name ON agents(session, name) WHERE status != 'closed';
CREATE INDEX agents_session_status ON agents(session, status);
CREATE INDEX agents_session_name ON agents(session, name, id);
CREATE INDEX agents_host_agent_id ON agents(session, host_agent_id);
${SEARCH_TRIGGERS}`,
  // A run keeps its workflow as launched, like an agent its kind; status is checked in code.
  `
CREATE TABLE workflow_runs (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  review_rounds INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX workflow_runs_session ON workflow_runs(session);
CREATE INDEX workflow_runs_agent ON workflow_runs(agent_id);
ALTER TABLE agents ADD COLUMN workflow_run INTEGER REFERENCES workflow_runs(id) ON DELETE SET NULL;
ALTER TABLE agents ADD COLUMN step_index INTEGER;
`,
  `${CHANGES_TABLE}
${changeTriggers(V22_CHANGE_SOURCES)}`,
  // The changes feed covers workflow runs too.
  changeTriggers(V22_CHANGE_SOURCES),
  // Implement's contract already hands in questions; v20 froze its produces at [worktree].
  `
UPDATE agents
SET kind_def = json_set(kind_def, '$.produces', json('["questions","worktree"]'))
WHERE json_extract(kind_def, '$.root') = 'implement'
  AND json(json_extract(kind_def, '$.produces')) = '["worktree"]';
`,
  // An item under discussion stays as it was; the discussion holds the state until it settles.
  // backend_ref: the thread holding the discussion, on hosts that open one.
  `
CREATE TABLE discussions (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  item TEXT NOT NULL CHECK (item IN ('finding', 'question')),
  n INTEGER NOT NULL CHECK (n >= 1),
  opened_at TEXT NOT NULL,
  settled_at TEXT,
  outcome TEXT,
  backend_ref TEXT
);
CREATE UNIQUE INDEX discussions_open_item ON discussions(agent_id, item, n)
  WHERE settled_at IS NULL;
CREATE INDEX discussions_agent ON discussions(agent_id);
ALTER TABLE review_findings ADD COLUMN deferred_this_round INTEGER NOT NULL DEFAULT 0;
`,
  changeTriggers([DISCUSSION_CHANGE_SOURCE]),
  // Harness replaces backend (claude becomes claude-code) and interface replaces host; mode follows
  // the interface, checked by a rebuild of sessions. attached_to holds the process driving the
  // session, as JSON, or NULL when detached.
  `
ALTER TABLE agents RENAME COLUMN backend TO harness;
ALTER TABLE agents RENAME COLUMN backend_ref TO harness_ref;
ALTER TABLE agents RENAME COLUMN host_agent_id TO harness_agent_id;
DROP INDEX agents_host_agent_id;
CREATE INDEX agents_harness_agent_id ON agents(session, harness_agent_id);
UPDATE agents SET harness = 'claude-code' WHERE harness = 'claude';
ALTER TABLE sessions RENAME COLUMN backend TO harness;
ALTER TABLE sessions RENAME COLUMN backend_ref TO harness_ref;
ALTER TABLE sessions RENAME COLUMN host TO interface;
ALTER TABLE sessions RENAME COLUMN host_pid TO harness_pid;
DROP INDEX sessions_host_pid;
ALTER TABLE sessions DROP COLUMN plugin_version;
UPDATE sessions SET harness = 'claude-code' WHERE harness = 'claude';
UPDATE sessions SET profile_def = replace(replace(profile_def, '"backend":"claude"', '"harness":"claude-code"'), '"backend":', '"harness":')
WHERE profile_def IS NOT NULL;
UPDATE workflow_runs SET snapshot = replace(replace(snapshot, '"backend":"claude"', '"harness":"claude-code"'), '"backend":', '"harness":');
ALTER TABLE discussions RENAME COLUMN backend_ref TO harness_ref;
CREATE TABLE sessions_new (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  name TEXT,
  purpose TEXT,
  kind TEXT NOT NULL DEFAULT 'temp' CHECK (kind IN ('active', 'temp')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'archived')),
  cwd TEXT,
  repo TEXT,
  interface TEXT NOT NULL DEFAULT 'claude-code',
  mode TEXT NOT NULL DEFAULT 'interactive' CHECK (mode IN ('interactive', 'server')),
  attached_to TEXT,
  harness_pid INTEGER,
  hooked_at TEXT,
  last_title TEXT,
  parent_id TEXT REFERENCES sessions(id),
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  ended_at TEXT,
  turn TEXT CHECK (turn IN ('working', 'waiting', 'failed')),
  turn_started_at TEXT,
  harness TEXT,
  model TEXT,
  harness_ref TEXT,
  profile TEXT,
  profile_def TEXT,
  summary TEXT,
  CHECK (kind = 'temp' OR name IS NOT NULL)
);
INSERT INTO sessions_new (id, workspace, name, purpose, kind, status, cwd, repo, interface, mode,
  harness_pid, hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at,
  turn, turn_started_at, harness, model, harness_ref, profile, profile_def, summary)
SELECT id, workspace, name, purpose, kind, status, cwd, repo, interface,
  CASE WHEN interface = 'rucher' THEN 'server' ELSE 'interactive' END,
  harness_pid, hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at,
  turn, turn_started_at, harness, model, harness_ref, profile, profile_def, summary
FROM sessions;
DROP TABLE sessions;
-- Other tables' triggers name sessions: the modern rename would refuse them while it is gone.
PRAGMA legacy_alter_table = ON;
ALTER TABLE sessions_new RENAME TO sessions;
PRAGMA legacy_alter_table = OFF;
CREATE INDEX sessions_workspace_status ON sessions(workspace, status, last_active_at);
CREATE UNIQUE INDEX sessions_workspace_name ON sessions(workspace, name) WHERE name IS NOT NULL;
CREATE INDEX sessions_harness_pid ON sessions(interface, harness_pid, hooked_at);
${SEARCH_TRIGGERS}
${changeTriggers(V22_CHANGE_SOURCES.filter((source) => source.table === 'sessions'))}
`,
  // The cursor harness is named after its product, grok-build.
  `
UPDATE agents SET harness = 'grok-build' WHERE harness = 'cursor';
UPDATE sessions SET harness = 'grok-build' WHERE harness = 'cursor';
UPDATE sessions SET profile_def = replace(profile_def, '"harness":"cursor"', '"harness":"grok-build"')
WHERE profile_def IS NOT NULL;
UPDATE workflow_runs SET snapshot = replace(snapshot, '"harness":"cursor"', '"harness":"grok-build"');
`,
  // Notes leave Carnet without export, with the active days that aged them and the record of the
  // repos whose notes a session got: what is worth keeping lives in instruction files. Dropping a
  // table drops its triggers; its index rows, feed rows and attachments go here.
  `
DELETE FROM search_docs WHERE source = 'note';
DELETE FROM changes WHERE entity = 'note';
UPDATE agents SET attachments = (
  SELECT json_group_array(json(value)) FROM json_each(agents.attachments)
  WHERE json_extract(value, '$.type') <> 'notes'
)
WHERE attachments IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM json_each(agents.attachments) WHERE json_extract(value, '$.type') = 'notes'
  );
DROP TABLE note_citations;
DROP TABLE note_repos;
DROP TABLE notes;
DROP TABLE active_days;
DROP TABLE session_repos;
`,
  // An agent stopped by its environment waits on the human as blocked, with the cause it gave.
  `
CREATE TABLE agents_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'blocked', 'closed')),
  note TEXT,
  report_path TEXT,
  base_commit TEXT,
  worktree TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  harness_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT NOT NULL,
  promoted_from TEXT,
  target TEXT,
  blocked_on TEXT,
  sandbox TEXT,
  launch_requested_at TEXT,
  status_since TEXT,
  harness TEXT,
  model TEXT,
  harness_ref TEXT,
  kind_def TEXT NOT NULL,
  context TEXT CHECK (context IN ('fork', 'cold')),
  mission TEXT,
  attachments TEXT,
  produced TEXT,
  recommended_then TEXT,
  workflow_run INTEGER REFERENCES workflow_runs(id) ON DELETE SET NULL,
  step_index INTEGER,
  blocked_cause TEXT
);
INSERT INTO agents_new (${V30_AGENT_COLUMNS})
SELECT ${V30_AGENT_COLUMNS} FROM agents;
DROP TABLE agents;
-- Other tables' triggers name agents: the modern rename would refuse them while it is gone.
PRAGMA legacy_alter_table = ON;
ALTER TABLE agents_new RENAME TO agents;
PRAGMA legacy_alter_table = OFF;
CREATE UNIQUE INDEX agents_open_name ON agents(session, name) WHERE status != 'closed';
CREATE INDEX agents_session_status ON agents(session, status);
CREATE INDEX agents_session_name ON agents(session, name, id);
CREATE INDEX agents_harness_agent_id ON agents(session, harness_agent_id);
${SEARCH_TRIGGERS}
${changeTriggers(V22_CHANGE_SOURCES.filter((source) => source.table === 'agents'))}
`,
  // The decision journal, and the queue of what the server tells a session's main. Neither joins
  // the changes feed: the main.context event carries the delivered lines.
  `
CREATE TABLE decisions (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  usage TEXT NOT NULL,
  level INTEGER NOT NULL,
  actor TEXT NOT NULL,
  mode TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT,
  action TEXT NOT NULL,
  human_answer TEXT,
  latency_ms INTEGER,
  at TEXT NOT NULL
);
CREATE INDEX decisions_session ON decisions(session, id);
CREATE INDEX decisions_agent ON decisions(agent_id);
CREATE INDEX decisions_usage ON decisions(usage, at);
CREATE TABLE main_context (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  data TEXT NOT NULL,
  actor TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  via TEXT
);
CREATE INDEX main_context_session ON main_context(session, id);
CREATE INDEX main_context_agent ON main_context(agent_id);
`,
  `
ALTER TABLE agents ADD COLUMN effort TEXT;
ALTER TABLE agents ADD COLUMN deferred INTEGER NOT NULL DEFAULT 0;
`,
  'ALTER TABLE sessions ADD COLUMN effort TEXT;',
  // A session is archived by a date, not by the process status; the unused summary goes.
  `
CREATE TABLE sessions_new (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  name TEXT,
  purpose TEXT,
  kind TEXT NOT NULL DEFAULT 'temp' CHECK (kind IN ('active', 'temp')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle')),
  cwd TEXT,
  repo TEXT,
  interface TEXT NOT NULL DEFAULT 'claude-code',
  mode TEXT NOT NULL DEFAULT 'interactive' CHECK (mode IN ('interactive', 'server')),
  attached_to TEXT,
  harness_pid INTEGER,
  hooked_at TEXT,
  last_title TEXT,
  parent_id TEXT REFERENCES sessions(id),
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  ended_at TEXT,
  turn TEXT CHECK (turn IN ('working', 'waiting', 'failed')),
  turn_started_at TEXT,
  harness TEXT,
  model TEXT,
  harness_ref TEXT,
  profile TEXT,
  profile_def TEXT,
  effort TEXT,
  archived_at TEXT,
  CHECK (kind = 'temp' OR name IS NOT NULL)
);
INSERT INTO sessions_new (id, workspace, name, purpose, kind, status, cwd, repo, interface, mode,
  attached_to, harness_pid, hooked_at, last_title, parent_id, prompt_version, created_at,
  last_active_at, ended_at, turn, turn_started_at, harness, model, harness_ref, profile, profile_def,
  effort, archived_at)
SELECT id, workspace, name, purpose, kind, CASE WHEN status = 'archived' THEN 'idle' ELSE status END,
  cwd, repo, interface, mode, attached_to, harness_pid, hooked_at, last_title, parent_id,
  prompt_version, created_at, last_active_at, ended_at, turn, turn_started_at, harness, model,
  harness_ref, profile, profile_def, effort,
  CASE WHEN status = 'archived' THEN last_active_at END
FROM sessions;
DROP TABLE sessions;
-- Other tables' triggers name sessions: the modern rename would refuse them while it is gone.
PRAGMA legacy_alter_table = ON;
ALTER TABLE sessions_new RENAME TO sessions;
PRAGMA legacy_alter_table = OFF;
CREATE INDEX sessions_workspace_status ON sessions(workspace, status, last_active_at);
CREATE INDEX sessions_workspace_archived ON sessions(workspace, archived_at);
CREATE UNIQUE INDEX sessions_workspace_name ON sessions(workspace, name) WHERE name IS NOT NULL;
CREATE INDEX sessions_harness_pid ON sessions(interface, harness_pid, hooked_at);
${SEARCH_TRIGGERS_V34}
${changeTriggers(V22_CHANGE_SOURCES.filter((source) => source.table === 'sessions'))}
`,
  // A launch the human asked of the main: the request, then the card the main prepared for it.
  `
CREATE TABLE launch_cards (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('requested', 'ready', 'launched', 'dismissed')),
  request TEXT NOT NULL,
  card TEXT,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX launch_cards_session ON launch_cards(session, status);
${changeTriggers([V35_LAUNCH_CARD_CHANGE_SOURCE])}
`,
  // A launch proposal is what a launch card was called.
  `
DROP TRIGGER IF EXISTS launch_cards_changes_insert;
DROP TRIGGER IF EXISTS launch_cards_changes_update;
DROP TRIGGER IF EXISTS launch_cards_changes_delete;
DROP INDEX launch_cards_session;
ALTER TABLE launch_cards RENAME TO launch_proposals;
ALTER TABLE launch_proposals RENAME COLUMN card TO fields;
CREATE INDEX launch_proposals_session ON launch_proposals(session, status);
UPDATE changes SET entity = 'launch_proposal' WHERE entity = 'launch_card';
${changeTriggers([LAUNCH_PROPOSAL_CHANGE_SOURCE])}
`,
  // The agents' log in the main's chat: what changed on the agents, said once and kept a week.
  `
CREATE TABLE agent_lines (
  id TEXT PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX agent_lines_session ON agent_lines(session, at);
`,
  // A discussion is a thread with its agent: the agent's proposal, where the thread begins in the
  // agent's transcript, and where each of its turns begins.
  `
ALTER TABLE discussions ADD COLUMN proposal TEXT;
ALTER TABLE discussions ADD COLUMN started_at_ref TEXT;
CREATE TABLE discussion_turns (
  id INTEGER PRIMARY KEY,
  discussion_id INTEGER NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
  start_ref TEXT NOT NULL
);
CREATE INDEX discussion_turns_discussion ON discussion_turns(discussion_id);
`,
  // Later: an item put off to the end of the queue, or until a given agent has handed in. The agent
  // waited on releases its waiting items when it leaves running or blocked, or closes.
  `
ALTER TABLE agents ADD COLUMN later TEXT CHECK (later IN ('plain', 'after', 'recalled'));
ALTER TABLE agents ADD COLUMN later_after TEXT;
CREATE TRIGGER agents_later_release AFTER UPDATE OF status ON agents
WHEN NEW.status NOT IN ('running', 'blocked')
BEGIN
  UPDATE agents SET later = 'recalled'
  WHERE session = NEW.session AND later = 'after' AND later_after = NEW.name;
END;
`,
  // Why a proposal the server made was not launched, for the supervisor to read.
  `ALTER TABLE launch_proposals ADD COLUMN problem TEXT;`,
  // When a thread's turn ended: what the transcript records later is not the thread's.
  `ALTER TABLE discussion_turns ADD COLUMN ended_at TEXT;`,
  // The agent ended with its worktree as it found it: there is nothing to apply.
  `ALTER TABLE agents ADD COLUMN nothing_to_apply INTEGER NOT NULL DEFAULT 0;`,
  // Every agent works for a job. The open families already stored get theirs: a workflow run is
  // one, any other agent follows its targets up to their root.
  `${LEAVE_DEAD_RUNS}
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT 'session' CHECK (owner IN ('session')),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_session ON jobs(session);
ALTER TABLE agents ADD COLUMN job INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
ALTER TABLE workflow_runs ADD COLUMN job INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
CREATE INDEX agents_job ON agents(job);
CREATE INDEX workflow_runs_job ON workflow_runs(job);

CREATE TEMP TABLE job_parent AS
SELECT a.id AS id,
  CASE WHEN a.workflow_run IS NULL AND a.target != 'main' AND a.target NOT LIKE 'main:%'
  THEN COALESCE(
    (SELECT MAX(p.id) FROM agents p
     WHERE p.session = a.session AND p.name = a.target AND p.id < a.id),
    (SELECT MAX(p.id) FROM agents p
     WHERE p.session = a.session AND p.name = a.target AND p.id != a.id)
  ) END AS parent
FROM agents a
WHERE a.session IN (
  SELECT session FROM agents WHERE status != 'closed'
  UNION
  SELECT session FROM workflow_runs WHERE status IN ('running', 'looping')
);
CREATE TEMP TABLE job_root AS
WITH RECURSIVE chain(id, root) AS (
  SELECT id, id FROM job_parent WHERE parent IS NULL
  UNION
  SELECT job_parent.id, chain.root FROM job_parent JOIN chain ON job_parent.parent = chain.id
)
SELECT id, root FROM chain;
-- Agents targeting each other have no root.
INSERT INTO job_root SELECT id, id FROM job_parent WHERE id NOT IN (SELECT id FROM job_root);
-- A run's family is its negated id, any other its root agent's id.
CREATE TEMP TABLE job_member AS
SELECT job_root.id AS id,
  CASE WHEN root.workflow_run IS NULL THEN root.id ELSE -root.workflow_run END AS family
FROM job_root JOIN agents root ON root.id = job_root.root;
CREATE TEMP TABLE job_family (job INTEGER PRIMARY KEY, family INTEGER NOT NULL, lead INTEGER);
INSERT INTO job_family (family, lead)
SELECT m.family,
  CASE WHEN m.family < 0 THEN (SELECT MIN(id) FROM agents WHERE workflow_run = -m.family)
  ELSE m.family END
FROM job_member m JOIN agents a ON a.id = m.id
GROUP BY m.family
HAVING SUM(a.status != 'closed') > 0
  OR (m.family < 0 AND EXISTS (
    SELECT 1 FROM workflow_runs r
    WHERE r.id = -m.family AND r.status IN ('running', 'looping')
  ))
ORDER BY MIN(m.id);
INSERT INTO jobs (id, session, title, created_at, updated_at)
SELECT f.job, a.session, upper(substr(a.words, 1, 1)) || substr(a.words, 2), a.started_at, a.started_at
FROM job_family f JOIN (
  SELECT id, session, started_at, trim(replace(replace(name, '-', ' '), '_', ' ')) AS words FROM agents
) a ON a.id = f.lead;
UPDATE agents SET job =
  (SELECT f.job FROM job_member m JOIN job_family f ON f.family = m.family WHERE m.id = agents.id)
WHERE id IN (SELECT m.id FROM job_member m JOIN job_family f ON f.family = m.family);
UPDATE workflow_runs SET job = (SELECT job FROM job_family WHERE family = -workflow_runs.id)
WHERE id IN (SELECT -family FROM job_family WHERE family < 0);
DROP TABLE job_parent;
DROP TABLE job_root;
DROP TABLE job_member;
DROP TABLE job_family;

${jobStateTrigger('agents_job_state', 'UPDATE OF status, job ON agents', 'OLD.job, NEW.job')}
${jobStateTrigger('agents_job_state_insert', 'INSERT ON agents', 'NEW.job')}
${jobStateTrigger('workflow_runs_job_state', 'UPDATE OF status, job ON workflow_runs', 'OLD.job, NEW.job')}
${jobStateTrigger('workflow_runs_job_state_insert', 'INSERT ON workflow_runs', 'NEW.job')}
${changeTriggers([JOB_CHANGE_SOURCE])}
`,
  // What waits to be read by a session. It joins no changes feed: the chat events carry it.
  `
CREATE TABLE message_queue (
  id TEXT PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'server', 'wake')),
  text TEXT NOT NULL,
  images TEXT,
  label TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'forced', 'read', 'withdrawn', 'failed')),
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX message_queue_session ON message_queue(session, state, position);
`,
  // The supervisor's replies, what a session was told and when a proposal was put off.
  `
CREATE TABLE reply_lines (
  id TEXT PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item TEXT,
  job INTEGER,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  to_type TEXT NOT NULL,
  to_name TEXT,
  text TEXT NOT NULL,
  sent TEXT,
  state TEXT NOT NULL,
  at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX reply_lines_session ON reply_lines(session, at);
CREATE INDEX reply_lines_agent ON reply_lines(agent_id);
ALTER TABLE main_context ADD COLUMN line TEXT;
ALTER TABLE main_context ADD COLUMN text TEXT;
ALTER TABLE agent_lines ADD COLUMN job INTEGER;
ALTER TABLE launch_proposals ADD COLUMN later_at TEXT;
`,
  `
CREATE TABLE plan_versions (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('agent', 'supervisor', 'session')),
  content TEXT NOT NULL,
  frozen_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, n)
);
`,
  // v43 left a running or looping run with no job when every agent of it was already closed.
  `${LEAVE_DEAD_RUNS}
CREATE TEMP TABLE job_repair AS
SELECT r.id AS run, r.session, r.started_at, r.name,
  (SELECT a.job FROM agents a
   WHERE a.workflow_run = r.id AND a.job IS NOT NULL ORDER BY a.id LIMIT 1) AS existing,
  trim(replace(replace(COALESCE(
    (SELECT a.name FROM agents a WHERE a.workflow_run = r.id ORDER BY a.id LIMIT 1),
    r.name
  ), '-', ' '), '_', ' ')) AS words
FROM workflow_runs r
WHERE r.job IS NULL AND r.status IN ('running', 'looping');

UPDATE workflow_runs SET job = (SELECT existing FROM job_repair WHERE run = workflow_runs.id)
WHERE id IN (SELECT run FROM job_repair WHERE existing IS NOT NULL);

DELETE FROM job_repair WHERE existing IS NOT NULL;

CREATE TEMP TABLE job_repair_max AS SELECT COALESCE(MAX(id), 0) AS id FROM jobs;
INSERT INTO jobs (session, title, created_at, updated_at)
SELECT session, upper(substr(words, 1, 1)) || substr(words, 2), started_at, started_at
FROM job_repair ORDER BY run;

CREATE TEMP TABLE job_repair_new AS
SELECT r.run AS run, j.id AS job
FROM (SELECT run, ROW_NUMBER() OVER (ORDER BY run) AS n FROM job_repair) r
JOIN (
  SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS n FROM jobs
  WHERE id > (SELECT id FROM job_repair_max)
) j ON r.n = j.n;

UPDATE workflow_runs SET job = (SELECT job FROM job_repair_new WHERE run = workflow_runs.id)
WHERE id IN (SELECT run FROM job_repair_new);
UPDATE agents SET job = (SELECT job FROM workflow_runs WHERE id = agents.workflow_run)
WHERE job IS NULL AND workflow_run IN (
  SELECT id FROM workflow_runs WHERE job IS NOT NULL AND status IN ('running', 'looping')
);

DROP TABLE job_repair;
DROP TABLE job_repair_max;
DROP TABLE job_repair_new;
`,
  V48_ISOLATED,
  V49_APPLIES,
  V50_SPECS,
  V51_JOB_STEPS,
  `
ALTER TABLE sessions ADD COLUMN chosen_age TEXT;
ALTER TABLE sessions ADD COLUMN chosen_age_at TEXT;
`,
  // Until now, an agent nothing ran any more only said so in its note, written with the row.
  `
ALTER TABLE agents ADD COLUMN stop_kind TEXT CHECK (stop_kind IN ('down', 'paused'));
ALTER TABLE agents ADD COLUMN stop_cause TEXT;
ALTER TABLE agents ADD COLUMN stopped_at TEXT;
UPDATE agents SET stop_kind = 'down', stop_cause = substr(note, 10), stopped_at = updated_at
WHERE status = 'running' AND pending_status IS NULL AND note IN ('stopped: server restarted', 'stopped: session closed');
`,
  // No level of its own stands for the one of the kind.
  `
ALTER TABLE agents ADD COLUMN level INTEGER CHECK (level BETWEEN 1 AND 4);
ALTER TABLE agents ADD COLUMN waiting_for_room_since TEXT;
`,
  `
ALTER TABLE agents ADD COLUMN queued_waits_since TEXT;
-- Apart from agents: an entry may hold images, and every read of an agent would load them.
CREATE TABLE room_queue (
  agent_id INTEGER PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  entry TEXT NOT NULL
);
`,
  V56_ORCHESTRATOR,
  // A gesture on agents, told as its own line of a thread: the other lines leave it null.
  `
ALTER TABLE agent_lines ADD COLUMN gesture TEXT;
`,
  V58_NO_RUNS,
  V59_TYPED_WORDS,
  // Sent to an agent and not read yet; an id is shared by the agents one message reaches.
  `
CREATE TABLE agent_messages (
  seq INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  entry TEXT NOT NULL,
  UNIQUE (agent_id, id)
);
`,
  // detach_asked_at lets a later server finish a detach cut short. An approval now stands for every
  // step of its plan, those already approved included; dated as the job, to leave ages alone.
  `
ALTER TABLE sessions ADD COLUMN detach_asked_at TEXT;
INSERT INTO events (session, at, type, payload)
SELECT jobs.session, jobs.created_at, 'steps_confirmed',
  json_object('job', jobs.id, 'steps', json_group_array(job_steps.id))
FROM job_steps JOIN jobs ON jobs.id = job_steps.job
WHERE job_steps.preset_def IS NOT NULL AND job_steps.status = 'pending'
  AND job_steps.agent_id IS NULL
GROUP BY jobs.id;
`,
  `
ALTER TABLE sessions ADD COLUMN pinned_at TEXT;
-- Ageing counts from here once the pin is gone.
ALTER TABLE sessions ADD COLUMN unpinned_at TEXT;
`,
  V63_PERMISSIONS,
  // A harness out of tokens: models is empty for the whole account, sessions a JSON array.
  `
CREATE TABLE token_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  harness TEXT NOT NULL,
  models TEXT NOT NULL,
  since TEXT NOT NULL,
  until TEXT,
  choice TEXT,
  lifted INTEGER NOT NULL DEFAULT 0,
  sessions TEXT NOT NULL DEFAULT '[]',
  UNIQUE (harness, models)
);
`,
  // What a token limit holds, with what the user chose for it: `agent:<id>` or `session:<id>`.
  `
CREATE TABLE token_holds (
  subject TEXT PRIMARY KEY,
  session TEXT NOT NULL,
  limit_id INTEGER NOT NULL,
  choice TEXT,
  closed INTEGER NOT NULL DEFAULT 0
);
`,
  // What readers are left on while an index is invalid.
  `
CREATE TABLE spec_indexes (
  folder TEXT NOT NULL,
  index_file TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (folder, index_file)
);
`,
  // What a reader was last told, so a change is told once.
  `
ALTER TABLE spec_reads ADD COLUMN told TEXT;
CREATE TABLE spec_given (
  session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  folders TEXT NOT NULL
);
`,
  changeTriggers(V68_CHANGE_SOURCES),
  // Null for an answer given before: who gave it is not known.
  `
ALTER TABLE agent_questions ADD COLUMN answered_by TEXT;
`,
  // The journal of the machine's load. No reference to sessions or agents: it outlives them.
  `
-- One reading of the machine with the points then, shared by all that waited.
CREATE TABLE load_moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  reading TEXT,
  worst TEXT,
  holders TEXT NOT NULL,
  total INTEGER NOT NULL,
  ceiling INTEGER NOT NULL
);
CREATE TABLE load_waits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL,
  agent INTEGER,
  agent_name TEXT,
  command INTEGER,
  points INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  outcome TEXT,
  end_moment INTEGER REFERENCES load_moments(id)
);
CREATE INDEX load_waits_end_moment ON load_waits(end_moment);
CREATE TABLE load_wait_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wait INTEGER NOT NULL REFERENCES load_waits(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  moment INTEGER NOT NULL REFERENCES load_moments(id),
  reason TEXT NOT NULL
);
CREATE INDEX load_wait_steps_wait ON load_wait_steps(wait);
CREATE INDEX load_wait_steps_moment ON load_wait_steps(moment);
CREATE TABLE load_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  session TEXT,
  agent INTEGER,
  agent_name TEXT,
  from_points INTEGER NOT NULL,
  to_points INTEGER NOT NULL,
  cause TEXT NOT NULL,
  usage TEXT,
  reading TEXT
);
CREATE INDEX load_points_at ON load_points(at);
CREATE TABLE load_commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL,
  agent INTEGER,
  agent_name TEXT,
  command TEXT NOT NULL,
  points INTEGER NOT NULL,
  asked_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  exit_code INTEGER,
  average_cpu REAL,
  peak_cpu REAL,
  peak_memory INTEGER
);
`,
  // The waits a higher machine.points would have spared, and each time it was proposed. Sessions is
  // a JSON array.
  `
CREATE TABLE load_spare_waits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  session TEXT NOT NULL,
  points INTEGER NOT NULL,
  waited INTEGER NOT NULL,
  cpu REAL NOT NULL,
  memory REAL NOT NULL
);
CREATE INDEX load_spare_waits_at ON load_spare_waits(at);
CREATE TABLE raise_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  from_points INTEGER NOT NULL,
  to_points INTEGER NOT NULL,
  waited INTEGER NOT NULL,
  cpu REAL NOT NULL,
  memory REAL NOT NULL,
  sessions TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT
);
${changeTriggers([RAISE_PROPOSAL_CHANGE_SOURCE])}
`,
  // Interrupted agents were told apart by their note alone: they become paused on request.
  `
UPDATE agents SET stop_kind = 'paused', stop_cause = 'on request', stopped_at = updated_at,
  note = NULL
WHERE status = 'running' AND pending_status IS NULL AND note = 'stopped on request'
  AND stop_kind IS NULL;
`,
  // Spec folders kept after a detach, an archive or a purge. No reference to sessions: they outlive
  // them. One row per workspace, folder and index; the latest place wins.
  `
CREATE TABLE detached_specs (
  id INTEGER PRIMARY KEY,
  workspace TEXT NOT NULL,
  path TEXT NOT NULL,
  index_file TEXT NOT NULL,
  place TEXT NOT NULL CHECK (place IN ('workspace', 'session', 'agent')),
  session_id TEXT,
  session_name TEXT,
  agent_name TEXT,
  detached_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE UNIQUE INDEX detached_specs_folder ON detached_specs(workspace, path, index_file);
INSERT INTO detached_specs (
  workspace, path, index_file, place, session_id, session_name, agent_name, detached_at
)
SELECT s.workspace, f.path, f.index_file,
  CASE WHEN f.agent_id IS NULL THEN 'session' ELSE 'agent' END,
  s.id, s.name, a.name, COALESCE(s.archived_at, f.added_at)
FROM spec_folders AS f
JOIN sessions AS s ON s.id = f.session
LEFT JOIN agents AS a ON a.id = f.agent_id
WHERE s.archived_at IS NOT NULL
ORDER BY s.archived_at, f.added_at, f.id
ON CONFLICT (workspace, path, index_file) DO UPDATE SET
  place = excluded.place,
  session_id = excluded.session_id,
  session_name = excluded.session_name,
  agent_name = excluded.agent_name,
  detached_at = excluded.detached_at,
  removed_at = NULL;
DELETE FROM spec_folders
WHERE session IN (SELECT id FROM sessions WHERE archived_at IS NOT NULL);
${changeTriggers([V73_DETACHED_SPECS_CHANGE_SOURCE])}
`,
  'ALTER TABLE jobs ADD COLUMN destination TEXT;',
  `
ALTER TABLE load_commands ADD COLUMN folder TEXT;
ALTER TABLE load_commands ADD COLUMN code TEXT;
`,
  `
CREATE TABLE machine_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  points INTEGER NOT NULL
);
`,
];

const preconditions: Readonly<Record<number, (db: DatabaseSync) => void>> = {
  20: (db) => {
    const names = Object.keys(V20_KIND_DEFS);
    const unknown = db
      .prepare(
        `SELECT DISTINCT kind FROM agents WHERE kind_def IS NULL
           AND kind NOT IN (${names.map(() => '?').join(', ')})`,
      )
      .all(...names) as { kind: string }[];
    if (unknown.length === 0) return;
    throw new Error(
      `Every agent now keeps its kind's definition, and these kinds have no built-in one: ${unknown.map((row) => row.kind).join(', ')}. ` +
        "Delete those agents with the previous rucher, or in SQL: DELETE FROM agents WHERE kind = '<kind>'",
    );
  },
  11: (db) => {
    const kept = db
      .prepare(
        `SELECT id, name FROM sessions WHERE workspace IS NULL AND NOT (${DISPOSABLE_SESSION})`,
      )
      .all() as { id: string; name: string | null }[];
    if (kept.length === 0) return;
    const list = kept.map((row) => row.name ?? row.id).join(', ');
    throw new Error(
      `Every session now needs a workspace, and these sessions without one hold agents, notes or forks: ${list}. ` +
        "Give each one a workspace with the previous rucher (rucher sessions move), or in SQL: UPDATE sessions SET workspace = '<name>' WHERE id = '<id>'",
    );
  },
};

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

function foreignKeyViolations(db: DatabaseSync): number {
  return db.prepare('PRAGMA foreign_key_check').all().length;
}

function knownVersion(db: DatabaseSync): number {
  const version = schemaVersion(db);
  if (version > migrations.length) {
    throw new RucherError(
      'SCHEMA_TOO_NEW',
      `The Carnet database is at schema v${version}, newer than this rucher (v${migrations.length}). ` +
        'Update rucher; sessions started before the update run the old version until they are restarted.',
    );
  }
  return version;
}

// `target` stops early, so a test can check one migration on the shape it produced.
export function migrate(db: DatabaseSync, target = migrations.length): void {
  if (knownVersion(db) >= target) return;
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
  // Table rebuilds need foreign keys off, and SQLite ignores that pragma inside a transaction.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (;;) {
      // Several processes open the database at once after an update: reading the version under
      // the write lock keeps a step another process already applied from running twice.
      db.exec('BEGIN IMMEDIATE');
      try {
        const version = knownVersion(db);
        const migration = version < target ? migrations[version] : undefined;
        if (migration === undefined) {
          db.exec('COMMIT');
          return;
        }
        preconditions[version + 1]?.(db);
        db.exec(migration);
        if (foreignKeyViolations(db) > 0) {
          throw new Error(`Migration ${version + 1} broke foreign keys`);
        }
        db.exec(`PRAGMA user_version = ${version + 1}`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  } finally {
    db.exec(`PRAGMA foreign_keys = ${foreignKeys.foreign_keys ? 'ON' : 'OFF'}`);
  }
}
