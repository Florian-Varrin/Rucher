import { type Carnet, jobBlocks, jobText, receivedLines, tellsStart } from '@rucher/core';
import type { JobLine } from '@rucher/protocol';

const AGENT_LINES = 2000;
export const RECEIVED_LINES = 2000;

// A start has its action line: the log does not tell it again.
const SAME_GESTURE_MILLISECONDS = 60_000;

/** The job lines of a session, from the lines of its agents' log: oldest first. */
export function jobLines(
  carnet: Carnet,
  session: string,
  // The jobs whose block is wanted; all of them without it.
  blocksFor?: ReadonlySet<number>,
): JobLine[] {
  const received = receivedLines(carnet, session, RECEIVED_LINES);
  const pending = new Set(carnet.mainContext.pending(session).map((item) => item.line));
  // Old events are purged: only the job itself keeps its line in place.
  const jobs = carnet.jobs.list(session);
  const opened = new Map(jobs.map((job) => [job.id, job.createdAt]));
  const blocks = jobBlocks(carnet, session, blocksFor);
  const started = carnet.agentLines
    .gestures(session)
    .filter((one) => !one.failed && one.action !== 'stop' && one.action !== 'pause');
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
  for (const { id, title } of jobs) {
    const key = `job-${id}`;
    if (!blocks.has(id) || lines.has(key)) continue;
    lines.set(key, { id: key, job: id, title, text: '', at: opened.get(id)!, events: [] });
  }
  const repeats = ({ agent, text, at, received, pending }: JobLine['events'][number]) =>
    !received &&
    !pending &&
    tellsStart(text) &&
    started.some(
      (one) =>
        one.agent === agent &&
        Math.abs(Date.parse(one.at) - Date.parse(at)) <= SAME_GESTURE_MILLISECONDS,
    );
  return [...lines.values()]
    .map((line) => {
      const block = line.job === null ? undefined : blocks.get(line.job);
      // A block stands for its job even when its events only repeat action lines.
      if (block) return { ...line, text: block.head, block };
      const quiet = line.events.every(repeats) ? { quiet: true as const } : {};
      return { ...line, text: jobText(line.events), ...quiet };
    })
    .toSorted((left, right) => left.at.localeCompare(right.at));
}
