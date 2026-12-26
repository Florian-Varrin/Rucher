// A job is open while one of its agents is, a run of it goes on or a step of it is left.
const STATE = `CASE WHEN EXISTS (SELECT 1 FROM agents WHERE job = jobs.id AND status != 'closed')
    OR EXISTS (SELECT 1 FROM workflow_runs WHERE job = jobs.id AND status IN ('running', 'looping'))
    OR EXISTS (SELECT 1 FROM job_steps WHERE job = jobs.id
      AND status NOT IN ('applied', 'done', 'skipped'))
    THEN 'open' ELSE 'closed' END`;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function stateTrigger(name: string, event: string, jobs: string): string {
  return `CREATE TRIGGER ${name} AFTER ${event} BEGIN
  UPDATE jobs SET state = ${STATE}, updated_at = ${NOW}
  WHERE id IN (${jobs}) AND state != ${STATE};
END;`;
}

const agentOrRunTrigger = (name: string, event: string, jobs: string) =>
  `DROP TRIGGER ${name};\n${stateTrigger(name, event, jobs)}`;

export const V51_AGENT_JOB_TRIGGERS = [
  stateTrigger('agents_job_state', 'UPDATE OF status, job ON agents', 'OLD.job, NEW.job'),
  stateTrigger('agents_job_state_insert', 'INSERT ON agents', 'NEW.job'),
].join('\n');

// Writes the job even when its state holds: that is what tells of a step's change.
function stepTrigger(name: string, event: string, job: string): string {
  return `CREATE TRIGGER ${name} AFTER ${event} ON job_steps BEGIN
  UPDATE jobs SET state = ${STATE}, updated_at = ${NOW} WHERE id = ${job};
END;`;
}

// `owner` loses its CHECK, so another owner needs no rebuild.
export const V51_JOB_STEPS = `
ALTER TABLE jobs DROP COLUMN owner;
ALTER TABLE jobs ADD COLUMN owner TEXT NOT NULL DEFAULT 'session';
ALTER TABLE jobs ADD COLUMN summary TEXT;
ALTER TABLE jobs ADD COLUMN deliver TEXT;
CREATE TABLE job_steps (
  job INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  definition TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  round INTEGER NOT NULL DEFAULT 0,
  preset_def TEXT,
  kind_def TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job, id)
);
CREATE INDEX job_steps_agent ON job_steps(agent_id);
DROP TRIGGER agents_job_state;
DROP TRIGGER agents_job_state_insert;
${V51_AGENT_JOB_TRIGGERS}
${agentOrRunTrigger('workflow_runs_job_state', 'UPDATE OF status, job ON workflow_runs', 'OLD.job, NEW.job')}
${agentOrRunTrigger('workflow_runs_job_state_insert', 'INSERT ON workflow_runs', 'NEW.job')}
${stepTrigger('job_steps_job_insert', 'INSERT', 'NEW.job')}
${stepTrigger('job_steps_job_update', 'UPDATE', 'NEW.job')}
${stepTrigger('job_steps_job_delete', 'DELETE', 'OLD.job')}
`;
