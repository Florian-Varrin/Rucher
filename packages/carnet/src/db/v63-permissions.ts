const end = (how: string, where: string) =>
  `UPDATE permissions SET ended = '${how}', ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE ended IS NULL AND ${where};`;

// A job with steps is closed between them: only its declared end, or a reopening, ends its permissions.
export const V63_PERMISSIONS = `
CREATE TABLE permissions (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  job INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  acts TEXT NOT NULL,
  words TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ended TEXT,
  ended_at TEXT
);
CREATE INDEX permissions_session ON permissions(session);
CREATE TRIGGER permissions_next_job AFTER INSERT ON jobs
BEGIN
  UPDATE permissions SET job = NEW.id WHERE session = NEW.session AND job IS NULL AND ended IS NULL;
END;
CREATE TRIGGER permissions_job_closed AFTER UPDATE OF state ON jobs
WHEN NEW.state != OLD.state
  AND (OLD.state = 'closed' OR NOT EXISTS (SELECT 1 FROM job_steps WHERE job = NEW.id))
BEGIN
  ${end('closed', 'job = NEW.id')}
END;
CREATE TRIGGER permissions_job_done AFTER INSERT ON events WHEN NEW.type = 'job_done'
BEGIN
  ${end('done', "job = json_extract(NEW.payload, '$.job')")}
END;
CREATE TRIGGER permissions_archived AFTER UPDATE OF archived_at ON sessions
WHEN NEW.archived_at IS NOT NULL
BEGIN
  ${end('archived', 'session = NEW.id')}
END;
`;
