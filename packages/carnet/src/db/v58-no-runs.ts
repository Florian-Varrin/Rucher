import { changeTriggers } from './changes-schema.ts';
import { SEARCH_TRIGGERS_V34 } from './search-schema.ts';
import { V22_CHANGE_SOURCES } from './v22-change-sources.ts';

const AGENT_COLUMNS = `id, session, name, task, status, note, report_path, isolated_space,
  queue_order, started_at, updated_at, harness_agent_id, pending_status, done_at, kind,
  promoted_from, target, blocked_on, sandbox, launch_requested_at, status_since, harness, model,
  harness_ref, kind_def, context, mission, attachments, produced, recommended_then, blocked_cause,
  effort, deferred, later, later_after, nothing_to_apply, job, provider_data, stop_kind,
  stop_cause, stopped_at, level, waiting_for_room_since, queued_waits_since, role`;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// A job is open while one of its agents is or a step of it is left.
const STATE = `CASE WHEN EXISTS (SELECT 1 FROM agents WHERE job = jobs.id AND status != 'closed')
    OR EXISTS (SELECT 1 FROM job_steps WHERE job = jobs.id
      AND status NOT IN ('applied', 'done', 'skipped'))
    THEN 'open' ELSE 'closed' END`;

const agentTrigger = (name: string, event: string, jobs: string) =>
  `CREATE TRIGGER ${name} AFTER ${event} BEGIN
  UPDATE jobs SET state = ${STATE}, updated_at = ${NOW}
  WHERE id IN (${jobs}) AND state != ${STATE};
END;`;

// Writes the job even when its state holds: that is what tells of a step's change.
const stepTrigger = (name: string, event: string, job: string) =>
  `DROP TRIGGER ${name};
CREATE TRIGGER ${name} AFTER ${event} ON job_steps BEGIN
  UPDATE jobs SET state = ${STATE}, updated_at = ${NOW} WHERE id = ${job};
END;`;

// A damaged row must not stop the database from opening.
const json = (column: string) => `CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END`;

// Looser than the match a launch makes, which only keeps more jobs open.
const squash = (text: string) =>
  `lower(replace(replace(replace(replace(${text}, ' ', ''), char(9), ''), char(10), ''), char(13), ''))`;

// lower() folds ASCII only: past it, titles of one length may be the same.
const sameTitle = (left: string, right: string) =>
  `(${squash(left)} = ${squash(right)} OR (${squash(left)} GLOB '*[^ -~]*'
    AND length(${squash(left)}) = length(${squash(right)})))`;

// The runs under way to tell of: those with agents, and those not told of yet that have no job or
// alone hold it open.
const TOLD_RUNS = `
CREATE TEMP TABLE told_runs AS
SELECT r.* FROM workflow_runs r
WHERE r.status IN ('running', 'looping') AND (
  EXISTS (SELECT 1 FROM agents WHERE workflow_run = r.id)
  OR (
    (r.job IS NULL OR (
      EXISTS (SELECT 1 FROM jobs WHERE id = r.job AND state = 'open')
      AND NOT EXISTS (SELECT 1 FROM agents WHERE job = r.job AND status != 'closed')
    ))
    AND NOT EXISTS (SELECT 1 FROM main_context m WHERE m.session = r.session
      AND m.kind = 'workflows.removed' AND instr(m.data, '(run ' || r.id || ')') > 0)
  )
);`;

// What each run had yet to start is queued for its session before the run goes.
const NOTICE = `
INSERT INTO main_context (session, kind, data, created_at)
SELECT session, 'workflows.removed', json_object('runs', json_group_array(json(run))), ${NOW}
FROM (
  SELECT r.session, json_object('id', r.id, 'name', CAST(r.name AS TEXT),
    'recheck', json((SELECT json_group_array(json_array(name, target)) FROM (
      SELECT CAST(a.name AS TEXT) AS name, CAST(a.target AS TEXT) AS target FROM agents a
      WHERE a.workflow_run = r.id AND a.status != 'closed' AND a.target IS NOT NULL
        AND EXISTS (SELECT 1 FROM review_findings f WHERE f.agent_id = a.id AND f.decision = 'sent')
        AND NOT EXISTS (SELECT 1 FROM review_findings f WHERE f.agent_id = a.id
          AND (f.decision IS NULL OR f.decision IN ('fix', 'deferred')))
      ORDER BY a.id))),
    'agents', json((SELECT json_group_array(name) FROM (
      SELECT CAST(name AS TEXT) AS name FROM agents WHERE workflow_run = r.id AND status != 'closed' ORDER BY id))),
    'next', json((SELECT json_group_array(kind) FROM (
      SELECT CASE WHEN step.type = 'object' THEN
        CASE WHEN json_type(step.value, '$.kind') = 'text' THEN json_extract(step.value, '$.kind') END
      END AS kind
      FROM json_each(${json('r.snapshot')}, '$.steps') AS step
      WHERE step.key > r.step_index ORDER BY step.key
    ) WHERE kind IS NOT NULL))
  ) AS run
  FROM told_runs r ORDER BY r.id
)
GROUP BY session;`;

// What a waiting launch may follow: the job it says, and the agents it targets or attaches.
const WAITING = `
CREATE TEMP TABLE waiting AS
SELECT session, ${json('fields')} AS doc FROM launch_proposals
WHERE status IN ('requested', 'ready')
UNION ALL
SELECT session, ${json('request')} FROM launch_proposals
WHERE status IN ('requested', 'ready');
CREATE TEMP TABLE waiting_job AS
SELECT session, CAST(json_extract(doc, '$.job') AS TEXT) AS job FROM waiting;
CREATE TEMP TABLE waiting_agent AS
SELECT session, json_extract(doc, '$.target') AS agent FROM waiting
UNION ALL
SELECT session, CASE WHEN attached.type = 'object' THEN
  COALESCE(json_extract(attached.value, '$.agent'), json_extract(attached.value, '$.review')) END
FROM waiting, json_each(waiting.doc, '$.attachments') AS attached;`;

// A job waits for a launch that gives its number or title, a name it had before a rename the main
// has not read, or that follows one of its agents.
const AWAITED = `(
  EXISTS (SELECT 1 FROM waiting_job w WHERE w.session = jobs.session AND (
    ${squash('w.job')} = CAST(jobs.id AS TEXT) OR ${sameTitle('w.job', 'jobs.title')}))
  OR EXISTS (SELECT 1 FROM waiting_agent w JOIN agents a
    ON a.session = w.session AND (a.name = w.agent OR a.id = w.agent)
    WHERE a.job = jobs.id)
  OR EXISTS (SELECT 1 FROM waiting_job w JOIN main_context m ON m.session = w.session
    WHERE w.session = jobs.session AND m.kind = 'job.renamed' AND m.delivered_at IS NULL
      AND json_extract(${json('m.data')}, '$.job') = jobs.id
      AND ${sameTitle('w.job', `json_extract(${json('m.data')}, '$.from')`)})
)`;

// Workflow runs go. A reviewer waiting for its run's rework waits no more, and a job only a run
// kept open closes, unless a proposed launch still waits for it.
export const V58_NO_RUNS = `
${TOLD_RUNS}
${NOTICE}
UPDATE agents SET blocked_on = NULL
WHERE blocked_on = target AND workflow_run IN (SELECT id FROM told_runs);
CREATE TEMP TABLE run_jobs AS
SELECT DISTINCT job AS id FROM workflow_runs
WHERE job IS NOT NULL AND status IN ('running', 'looping');
DROP TABLE told_runs;

${stepTrigger('job_steps_job_insert', 'INSERT', 'NEW.job')}
${stepTrigger('job_steps_job_update', 'UPDATE', 'NEW.job')}
${stepTrigger('job_steps_job_delete', 'DELETE', 'OLD.job')}

CREATE TABLE agents_new (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  task TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('running', 'discussing', 'answer', 'review', 'apply', 'test', 'blocked', 'closed')),
  note TEXT,
  report_path TEXT,
  isolated_space TEXT,
  queue_order INTEGER,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  harness_agent_id TEXT,
  pending_status TEXT,
  done_at TEXT,
  kind TEXT,
  promoted_from TEXT,
  target TEXT,
  blocked_on TEXT,
  sandbox TEXT,
  launch_requested_at TEXT,
  status_since TEXT,
  harness TEXT,
  model TEXT,
  harness_ref TEXT,
  kind_def TEXT,
  context TEXT CHECK (context IN ('fork', 'cold')),
  mission TEXT,
  attachments TEXT,
  produced TEXT,
  recommended_then TEXT,
  blocked_cause TEXT,
  effort TEXT,
  deferred INTEGER NOT NULL DEFAULT 0,
  later TEXT CHECK (later IN ('plain', 'after', 'recalled')),
  later_after TEXT,
  nothing_to_apply INTEGER NOT NULL DEFAULT 0,
  job INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  provider_data TEXT,
  stop_kind TEXT CHECK (stop_kind IN ('down', 'paused')),
  stop_cause TEXT,
  stopped_at TEXT,
  level INTEGER CHECK (level BETWEEN 1 AND 4),
  waiting_for_room_since TEXT,
  queued_waits_since TEXT,
  role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('agent', 'orchestrator')),
  CHECK (CASE role
    WHEN 'orchestrator' THEN COALESCE(kind, kind_def, promoted_from, target, isolated_space,
      provider_data, sandbox, produced, recommended_then) IS NULL
    ELSE kind IS NOT NULL AND kind_def IS NOT NULL END)
);
INSERT INTO agents_new (${AGENT_COLUMNS})
SELECT ${AGENT_COLUMNS} FROM agents;
DROP TABLE agents;
DROP TABLE workflow_runs;
-- Other tables' triggers name agents: the modern rename would refuse them while it is gone.
PRAGMA legacy_alter_table = ON;
ALTER TABLE agents_new RENAME TO agents;
PRAGMA legacy_alter_table = OFF;
CREATE UNIQUE INDEX agents_open_name ON agents(session, name) WHERE status != 'closed';
CREATE UNIQUE INDEX agents_job_orchestrator ON agents(job)
  WHERE role = 'orchestrator' AND status != 'closed';
CREATE INDEX agents_session_status ON agents(session, status);
CREATE INDEX agents_session_name ON agents(session, name, id);
CREATE INDEX agents_harness_agent_id ON agents(session, harness_agent_id);
CREATE INDEX agents_job ON agents(job);
${SEARCH_TRIGGERS_V34}
${changeTriggers(V22_CHANGE_SOURCES.filter((source) => source.table === 'agents'))}
${agentTrigger('agents_job_state', 'UPDATE OF status, job ON agents', 'OLD.job, NEW.job')}
${agentTrigger('agents_job_state_insert', 'INSERT ON agents', 'NEW.job')}
CREATE TRIGGER agents_later_release AFTER UPDATE OF status ON agents
WHEN NEW.status NOT IN ('running', 'blocked')
BEGIN
  UPDATE agents SET later = 'recalled'
  WHERE session = NEW.session AND later = 'after' AND later_after = NEW.name;
END;
CREATE TRIGGER passed_up_agent_moved AFTER UPDATE OF status, done_at ON agents
WHEN NEW.done_at IS NOT OLD.done_at
  OR (NEW.status != OLD.status AND NEW.status IN ('running', 'test', 'closed'))
BEGIN
  DELETE FROM passed_up WHERE item = 'agent:' || NEW.id;
END;
CREATE TRIGGER jobs_lead_closed AFTER UPDATE OF status ON agents
WHEN NEW.role = 'orchestrator' AND NEW.status = 'closed' AND OLD.status != 'closed'
BEGIN
  UPDATE jobs SET owner = 'session', updated_at = ${NOW}
  WHERE id = NEW.job AND owner = 'orchestrator';
END;

${WAITING}
UPDATE jobs SET state = 'closed', updated_at = ${NOW}
WHERE id IN (SELECT id FROM run_jobs) AND state != ${STATE} AND NOT ${AWAITED};
DROP TABLE waiting;
DROP TABLE waiting_job;
DROP TABLE waiting_agent;
DROP TABLE run_jobs;
`;
