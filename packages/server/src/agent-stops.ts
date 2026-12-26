import {
  type Agent,
  type Carnet,
  type CarnetStore,
  localProcesses,
  holderAlive,
  resumeAll,
  resumeRefusal,
  runsAgents,
  type Session,
} from '@rucher/core';
import { type AgentResumeData, type MethodResult, RucherError } from '@rucher/protocol';
import { type AliveMark, processAlive } from '@rucher/system';
import { ALREADY_RUNNING, type Resumed } from './agent-runners.ts';

const SAME_BOOT_MS = 60_000;
const HOT_MARGIN = 8;
// How close to the server's last sign of life a shutting down machine stops the agents.
const SHUTDOWN_WINDOW_MS = 60_000;

export const TERMINAL_CLOSED_CAUSE = 'its terminal session closed';

export interface StopCauses {
  // For an agent the server ran.
  server: string;
  // For an agent of a session that ran in a terminal.
  terminal(agent: Agent): string;
  // The cause to write over one that a shutting down machine led to.
  instead(agent: Agent): string | undefined;
  // Nothing written before this is still running.
  since: number;
}

export interface Boot {
  boot: number;
  bootId?: string | undefined;
}

function clock(at: number, now: Date): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return `at ${time}`;
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${time}`;
}

/** What to say of agents found stopped, from what the previous server last wrote. */
export function stopCauses(
  previous: AliveMark | undefined,
  { boot, bootId }: Boot,
  now = new Date(),
): StopCauses {
  const rebooted =
    previous !== undefined &&
    (previous.bootId && bootId
      ? previous.bootId !== bootId
      : Math.abs(previous.boot - boot) > SAME_BOOT_MS);
  const cut = previous !== undefined && !previous.clean;
  let shutdown: string | undefined;
  if (rebooted && (cut || previous.signal)) {
    const { hottest } = previous;
    const hot = hottest && hottest.critical - hottest.temperature <= HOT_MARGIN;
    const degrees = hot ? `, at ${Math.round(hottest.temperature)} °C` : '';
    shutdown = `machine shut down ${clock(previous.at, now)}${degrees}`;
  }
  const beforeBoot = (agent: Agent) =>
    (previous === undefined || rebooted) && Date.parse(agent.updatedAt) < boot;
  return {
    server: shutdown ?? (cut ? 'server crashed' : 'server restarted'),
    terminal: (agent) =>
      beforeBoot(agent) ? (shutdown ?? 'machine restarted') : TERMINAL_CLOSED_CAUSE,
    instead: ({ stopped }) => {
      if (!previous?.signal || !stopped) return undefined;
      if (stopped.cause !== 'server stopped' && stopped.cause !== 'its process died') {
        return undefined;
      }
      return Math.abs(Date.parse(stopped.since) - previous.at) <= SHUTDOWN_WINDOW_MS
        ? shutdown
        : undefined;
    },
    since: previous && !rebooted ? Math.min(previous.boot, boot) : boot,
  };
}

// An agent of a terminal session runs inside that session's process, or not at all.
function inTerminal(carnet: Carnet, session: Session, agent: Agent, since: number): boolean {
  const written = Date.parse(agent.updatedAt);
  const holder = session.attachedTo;
  if (holder) {
    if (!holderAlive(holder, localProcesses(carnet.env))) return false;
    // What was last heard of before this process started died with an earlier one.
    return holder.kind !== 'interactive' || written >= Date.parse(holder.at);
  }
  if (session.status !== 'running') return false;
  if (session.harnessPid !== null && !processAlive(session.harnessPid)) return false;
  return written >= since;
}

/** The Carnet of a session, one whose workspace was removed included. */
export function carnetFor(store: CarnetStore, session: string): Carnet {
  try {
    return store.forSession(session);
  } catch (error) {
    if (error instanceof RucherError && error.code === 'WORKSPACE_NOT_FOUND') {
      return store.workspace(null);
    }
    throw error;
  }
}

/**
 * Marks down the agents at work that nothing runs. The server's own agents are marked as their
 * runners stop: only `startup` looks at them.
 */
export function markStoppedAgents(
  store: CarnetStore,
  causes: StopCauses,
  { startup, log }: { startup: boolean; log: (line: string) => void },
): boolean {
  let marked = false;
  for (const agent of store.workspace(null).agents.atWork()) {
    if (agent.stopped && !startup) continue;
    try {
      const carnet = carnetFor(store, agent.session);
      const session = carnet.sessions.require(agent.session);
      const server = runsAgents(carnet, session.id);
      let cause: string | undefined;
      if (agent.stopped) {
        cause = server ? causes.instead(agent) : undefined;
        if (cause !== undefined) carnet.agents.clearStop(agent.id);
      } else if (server) cause = startup && !agent.waitingForRoomSince ? causes.server : undefined;
      else if (!inTerminal(carnet, session, agent, causes.since)) cause = causes.terminal(agent);
      if (cause === undefined) continue;
      carnet.agents.markStopped(agent.id, { kind: 'down', cause });
      log(`agent ${agent.name} of ${agent.session} down: ${cause}`);
      marked = true;
    } catch (error) {
      log(`agent ${agent.name} of ${agent.session} not checked: ${(error as Error).message}`);
    }
  }
  return marked;
}

function cutMessage(agent: Agent): string {
  const why = agent.stopped ? `: ${agent.stopped.cause}` : '';
  return `You were cut off${why}. A file may be half written: check the files you were changing before you go on with your task.`;
}

export interface AgentResumerOptions {
  store: () => CarnetStore;
  resolve: (reference: string) => { carnet: Carnet; session: Session };
  resume: (
    agent: number,
    cut: () => string,
    options: { refusal?: (() => string | undefined) | undefined; force?: boolean },
  ) => Promise<Resumed>;
}

export function agentResumer({ store, resolve, resume }: AgentResumerOptions) {
  async function one(found: Agent, all: boolean, force = false): Promise<AgentResumeData> {
    const result = { session: found.session, agent: found.name };
    const refused = (reason: string) => ({ ...result, started: false, reason });
    try {
      const carnet = store().forSession(found.session);
      if (!runsAgents(carnet, found.session)) {
        return refused(
          found.stopped ? 'its session runs in a terminal: resume it there' : 'already running',
        );
      }
      const { reason, waiting, warning } = await resume(
        found.id,
        () => cutMessage(carnet.agents.byId(found.id) ?? found),
        { refusal: all ? () => resumeRefusal(carnet, found.id) : undefined, force },
      );
      // Resume all counted it down: opening its session may have started it already.
      const started = reason === undefined || (all && reason === ALREADY_RUNNING);
      if (started) return { ...result, started, ...(warning ? { warning } : {}) };
      return { ...refused(reason), ...(waiting ? { waiting } : {}) };
    } catch (error) {
      return refused((error as Error).message);
    }
  }

  return async ({
    session,
    agents,
    preview,
    force,
  }: {
    session?: string | undefined;
    agents?: string[] | undefined;
    preview?: boolean | undefined;
    force?: boolean | undefined;
  }): Promise<MethodResult<'agent.resume'>> => {
    const id = session === undefined ? undefined : resolve(session).session.id;
    if (agents) {
      const { carnet } = resolve(id!);
      const found = agents.map((name) => carnet.agents.require(id!, name));
      return { agents: await Promise.all(found.map((agent) => one(agent, false, force))) };
    }
    const { take, leftOut } = resumeAll(store(), id);
    if (preview) {
      const taken = take.map((agent) => ({
        session: agent.session,
        agent: agent.name,
        started: false,
      }));
      return { agents: taken, leftOut };
    }
    return { agents: await Promise.all(take.map((agent) => one(agent, true))), leftOut };
  };
}
