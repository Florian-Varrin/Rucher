import { type Carnet, jobText, receivedLines } from '@rucher/core';
import type { JobLine } from '@rucher/protocol';

const AGENT_LINES = 2000;
export const RECEIVED_LINES = 2000;

/** The job lines of a session, from the lines of its agents' log: oldest first. */
export function jobLines(carnet: Carnet, session: string): JobLine[] {
  const received = receivedLines(carnet, session, RECEIVED_LINES);
  const pending = new Set(carnet.mainContext.pending(session).map((item) => item.line));
  // Old events are purged: only the job itself keeps its line in place.
  const opened = new Map(carnet.jobs.list(session).map((job) => [job.id, job.createdAt]));
  const lines = new Map<string, JobLine>();
  for (const event of carnet.agentLines.list(session, AGENT_LINES)) {
    const { id, agent, text, at, job } = event;
    const key = job === null ? `agent-${agent}` : `job-${job}`;
    let line = lines.get(key);
    if (!line) {
      const place = (job === null ? undefined : opened.get(job)) ?? at;
      line = { id: key, job, title: event.jobTitle ?? null, text: '', at: place, events: [] };
      lines.set(key, line);
    }
    const read = received.get(id);
    line.events.push({
      id,
      agent,
      text,
      at,
      ...(read ? { received: read } : {}),
      ...(pending.has(id) ? { pending: true as const } : {}),
    });
  }
  return [...lines.values()]
    .map((line) => ({ ...line, text: jobText(line.events) }))
    .toSorted((left, right) => left.at.localeCompare(right.at));
}
