// What was typed to launch a job's first agent is for that work only: a message or an answer that
// hands a job over stays.
const drop = (job: string) =>
  `UPDATE jobs SET handover = NULL
  WHERE id = ${job} AND json_extract(handover, '$.source') = 'mission';`;

export const V59_TYPED_WORDS = `
CREATE TRIGGER jobs_typed_moved AFTER UPDATE OF state ON jobs WHEN NEW.state != OLD.state
BEGIN
  ${drop('NEW.id')}
END;
CREATE TRIGGER jobs_typed_done AFTER INSERT ON events WHEN NEW.type = 'job_done'
BEGIN
  ${drop("json_extract(NEW.payload, '$.job')")}
END;
`;
