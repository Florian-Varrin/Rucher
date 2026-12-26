import type { MethodName, MethodParams, MethodResult, RequestOptions } from '@rucher/protocol';

export interface StoppedAgent {
  session: string;
  agent: string;
}

export interface StopsState {
  // What resuming all would start, as the server last said.
  agents: StoppedAgent[];
  leftOut: { reason: string; count: number }[];
  // By `session/agent`: asked to resume, and put off by the human.
  resuming: string[];
  later: string[];
}

type Request = <M extends MethodName>(
  method: M,
  params: MethodParams<M>,
  options?: RequestOptions,
) => Promise<MethodResult<M>>;

export interface Stops {
  read(): Promise<void>;
  // All of them, or one; returns a line for each that did not start.
  resume(one?: StoppedAgent): Promise<string[]>;
  // Starts one that waits for room; returns what the server says of it.
  startNow(one: StoppedAgent): Promise<string[]>;
  putOff(): void;
}

const keyOf = ({ session, agent }: StoppedAgent): string => `${session}/${agent}`;

export function offeredStops(stops: StopsState): StoppedAgent[] {
  return stops.agents.filter((item) => !isResuming(stops, item));
}

export function stopsLine(stops: StopsState): { text: string; count: number } | null {
  const offered = offeredStops(stops);
  const count = offered.length;
  if (count === 0) {
    const resuming = stops.resuming.length;
    if (resuming === 0) return null;
    return { text: `Resuming ${resuming} ${resuming === 1 ? 'agent' : 'agents'}…`, count };
  }
  if (offered.every((item) => stops.later.includes(keyOf(item)))) return null;
  const text = count === 1 ? '1 agent stopped. Resume it?' : `${count} agents stopped. Resume all?`;
  return { text, count };
}

// Longer than a double click, so its second half finds the same row.
const ROW_HOLD_MS = 1000;

export const isResuming = (stops: StopsState, item: StoppedAgent): boolean =>
  stops.resuming.includes(keyOf(item));

// The server starts two at a time, each given a minute to answer.
export function resumeTimeout(count: number): number {
  return Math.ceil(count / 2) * 60_000 + 30_000;
}

export function createStops(stops: StopsState, request: Request): Stops {
  const release = (keys: string[]) => {
    stops.resuming = stops.resuming.filter((key) => !keys.includes(key));
  };

  // `done`: resumes that ended, released along with the list so no row shows as offered in between.
  async function read(done: string[] = []): Promise<void> {
    try {
      const { agents, leftOut = [] } = await request('agent.resume', { preview: true });
      release(done);
      const next: StoppedAgent[] = agents.map(({ session, agent }) => ({ session, agent }));
      const listed = new Set(next.map(keyOf));
      // One being resumed keeps its place, even once the server no longer counts it.
      stops.agents.forEach((item, index) => {
        if (isResuming(stops, item) && !listed.has(keyOf(item))) next.splice(index, 0, item);
      });
      stops.agents = next;
      stops.leftOut = leftOut;
      const stopped = new Set(next.map(keyOf));
      stops.later = stops.later.filter((key) => stopped.has(key));
    } catch {
      // Kept as last said: a lost connection reads again once back.
      release(done);
    }
  }

  return {
    read: () => read(),
    async resume(one) {
      const asked = one ? [one].filter((item) => !isResuming(stops, item)) : offeredStops(stops);
      if (asked.length === 0) return [];
      const keys = asked.map(keyOf);
      stops.resuming.push(...keys);
      const held = one && new Promise((resolve) => setTimeout(resolve, ROW_HOLD_MS));
      try {
        const preview = await request('agent.resume', { preview: true });
        const { agents } = await request(
          'agent.resume',
          one ? { session: one.session, agents: [one.agent] } : {},
          { timeoutMs: resumeTimeout(preview.agents.length) },
        );
        return agents
          .filter((item) => !item.started)
          .map(({ agent, waiting, reason }) =>
            waiting ? `${agent}: ${reason}` : `${agent} did not resume: ${reason}`,
          );
      } finally {
        await held;
        await read(keys);
      }
    },
    async startNow({ session, agent }) {
      const { agents } = await request(
        'agent.resume',
        { session, agents: [agent], force: true },
        { timeoutMs: resumeTimeout(1) },
      );
      return agents.flatMap(({ agent, started, reason, warning }) =>
        started ? (warning ?? []) : `${agent} did not start: ${reason}`,
      );
    },
    putOff() {
      stops.later = [...stops.later, ...offeredStops(stops).map(keyOf)];
    },
  };
}
