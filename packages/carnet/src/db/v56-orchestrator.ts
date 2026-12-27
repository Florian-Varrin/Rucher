import { changeTriggers, PASSED_UP_CHANGE_SOURCE } from './changes-schema.ts';
import { SEARCH_TRIGGERS_V34 } from './search-schema.ts';
import { V51_AGENT_JOB_TRIGGERS } from './v51-job-steps.ts';
import { V22_CHANGE_SOURCES } from './v22-change-sources.ts';

const AGENT_COLUMNS = `id, session, name, task, status, note, report_path, isolated_space,
  queue_order, started_at, updated_at, harness_agent_id, pending_status, done_at, kind,
  promoted_from, target, blocked_on, sandbox, launch_requested_at, status_since, harness, model,
  harness_ref, kind_def, context, mission, attachments, produced, recommended_then, workflow_run,
  step_index, blocked_cause, effort, deferred, later, later_after, nothing_to_apply, job,
  provider_data, stop_kind, stop_cause, stopped_at, level, waiting_for_room_since,
  queued_waits_since`;

// Item ids are reused, so a mark goes with what it was put on.
const forgetRow = (table: string, item: string) => `
CREATE TRIGGER passed_up_${item}_gone AFTER DELETE ON ${table} BEGIN
  DELETE FROM passed_up WHERE item = '${item}:' || OLD.agent_id || ':' || OLD.n;
END;`;

// Only an orchestrator has no kind, and it has neither deliverable nor a space of its own.
export const V56_ORCHESTRATOR = `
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
  workflow_run INTEGER REFERENCES workflow_runs(id) ON DELETE SET NULL,
  step_index INTEGER,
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
      provider_data, sandbox, produced, recommended_then, workflow_run) IS NULL
    ELSE kind IS NOT NULL AND kind_def IS NOT NULL END)
);
INSERT INTO agents_new (${AGENT_COLUMNS})
SELECT ${AGENT_COLUMNS} FROM agents;
DROP TABLE agents;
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
${V51_AGENT_JOB_TRIGGERS}
CREATE TRIGGER agents_later_release AFTER UPDATE OF status ON agents
WHEN NEW.status NOT IN ('running', 'blocked')
BEGIN
  UPDATE agents SET later = 'recalled'
  WHERE session = NEW.session AND later = 'after' AND later_after = NEW.name;
END;

ALTER TABLE jobs ADD COLUMN handover TEXT;
ALTER TABLE events ADD COLUMN authorised_by TEXT;
ALTER TABLE events ADD COLUMN authorised_words TEXT;
CREATE TABLE passed_up (
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  by TEXT NOT NULL,
  why TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (session, item)
);
${changeTriggers([PASSED_UP_CHANGE_SOURCE])}
${forgetRow('agent_questions', 'question')}
${forgetRow('review_findings', 'finding')}
CREATE TRIGGER passed_up_agent_moved AFTER UPDATE OF status, done_at ON agents
WHEN NEW.done_at IS NOT OLD.done_at
  OR (NEW.status != OLD.status AND NEW.status IN ('running', 'test', 'closed'))
BEGIN
  DELETE FROM passed_up WHERE item = 'agent:' || NEW.id;
END;
CREATE TRIGGER jobs_lead_closed AFTER UPDATE OF status ON agents
WHEN NEW.role = 'orchestrator' AND NEW.status = 'closed' AND OLD.status != 'closed'
BEGIN
  UPDATE jobs SET owner = 'session', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = NEW.job AND owner = 'orchestrator';
END;
`;
