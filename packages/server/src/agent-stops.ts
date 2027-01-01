import {
  type Agent,
  type Carnet,
  type CarnetStore,
  localProcesses,
  moveLead,
  pausedOnRequest,
  holderAlive,
  resumeAll,
  resumeRefusal,
  runsAgents,
  type Session,
  STILL_STARTING,
  unresumedContext,
} from '@rucher/core';
import { type AgentResumeData, type MethodResult, RucherError } from '@rucher/protocol';
import { type AliveMark, processAlive } from '@rucher/system';
import {
  ALREADY_RUNNING,
  INTERRUPTED_NOTE,
  type Resumed,
  STOPPED_BY_SHUTDOWN,
} from './agent-runners.ts';

const SAME_BOOT_MS = 60_000;
const HOT_MARGIN = 8;
// How close to the server's last sign of life a shutting down machine stops the agents.
const SHUTDOWN_WINDOW_MS = 60_000;
// A server that has run this long since it resumed by itself was not brought down by it.
export const RESUME_SETTLED_MS = 10 * 60_000;
// After this many crashes, what was running is left to a person.
export const RESUME_CRASH_LIMIT = 2;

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

export function rebootedSince(previous: Boot, { boot, bootId }: Boot): boolean {
  return previous.bootId && bootId
    ? previous.bootId !== bootId
    : !(Math.abs(previous.boot - boot) <= SAME_BOOT_MS);
}

/** What to say of agents found stopped, from what the previous server last wrote. */
export function stopCauses(
  previous: AliveMark | undefined,
  { boot, bootId }: Boot,
  now = new Date(),
): StopCauses {
  const rebooted = previous !== undefined && rebootedSince(previous, { boot, bootId });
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

/**
 * Whether the previous server was running an agent when it stopped or crashed, on a computer that
 * has not shut down since. Undefined when none is to be taken up.
 */
export function cutByServer(
  previous: AliveMark | undefined,
  boot: Boot,
): ((agent: Agent) => boolean) | undefined {
  if (!previous || rebootedSince(previous, boot)) return undefined;
  const causes = [STOPPED_BY_SHUTDOWN, 'server crashed', 'server restarted'];
  return ({ id, stopped, note }) =>
    note !== INTERRUPTED_NOTE &&
    !!stopped &&
    causes.includes(stopped.cause) &&
    // One an earlier resume did not get to was stopped long before.
    (!!previous.owed?.includes(id) ||
      Date.parse(stopped.since) >= previous.at - SHUTDOWN_WINDOW_MS);
}

/** How many times in a row a server crashed soon after it resumed by itself. */
export function resumeCrashes(previous: AliveMark | undefined): number {
  if (!previous) return 0;
  const { clean, signal, resumedAt, at, crashes = 0 } = previous;
  if (clean) return crashes;
  const soon = !signal && resumedAt !== undefined && at - resumedAt < RESUME_SETTLED_MS;
  return soon ? crashes + 1 : 0;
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
      if (agent.stopped) cause = server ? causes.instead(agent) : undefined;
      else if (server) cause = startup && !agent.waitingForRoomSince ? causes.server : undefined;
      else if (!inTerminal(carnet, session, agent, causes.since)) cause = causes.terminal(agent);
      if (cause === undefined) continue;
      if (agent.role === 'orchestrator') moveLead(carnet, agent.id, { to: 'close', cause });
      else if (agent.stopped) carnet.agents.recause(agent.id, cause);
      else carnet.agents.markStopped(agent.id, { kind: 'down', cause });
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

// Boots queue two at a time, so a whole lot can take far longer than a tool call should.
async function atMost(resumed: Promise<Resumed>, within: number | undefined): Promise<Resumed> {
  if (within === undefined) return resumed;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Resumed>((resolve) => {
    timer = setTimeout(() => resolve({ reason: STILL_STARTING, waiting: true }), within);
  });
  try {
    return await Promise.race([resumed, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface AgentResumerOptions {
  log: (line: string) => void;
  store: () => CarnetStore;
  resolve: (reference: string) => { carnet: Carnet; session: Session };
  resume: (
    agent: number,
    cut: () => string,
    options: { refusal?: (() => string | undefined) | undefined; force?: boolean },
  ) => Promise<Resumed>;
}

interface StartOptions {
  force?: boolean | undefined;
  // Resume all then takes the agents of the session paused on request too.
  paused?: boolean | undefined;
  within?: number | undefined;
  // Called as each one starts, not once all have.
  onStarted?: ((carnet: Carnet, agent: Agent) => void) | undefined;
}

export function agentResumer({ store, resolve, resume, log }: AgentResumerOptions) {
  // The answer went without this start: the main is told how it failed, unless the runner did.
  function followLate(carnet: Carnet, found: Agent, resumed: Promise<Resumed>, all: boolean) {
    const last = carnet.mainContext.list(found.session, { limit: 1 })[0]?.id ?? 0;
    void resumed
      .catch((error: unknown): Resumed => ({ reason: (error as Error).message }))
      .then(({ reason, waiting }) => {
        if (reason === undefined || waiting || (all && reason === ALREADY_RUNNING)) return;
        const agent = carnet.agents.byId(found.id);
        if (agent?.status !== 'running') return;
        const told = carnet.mainContext
          .list(found.session)
          .some(
            (item) => item.id > last && item.kind === 'agent.failed' && item.agentId === agent.id,
          );
        if (!told) carnet.mainContext.enqueue(found.session, unresumedContext(agent, reason));
      })
      .catch((error: unknown) => log(`agent ${found.name} start not told: ${String(error)}`));
  }

  async function one(
    found: Agent,
    all: boolean,
    { force = false, within, onStarted }: StartOptions,
  ): Promise<AgentResumeData> {
    const result = { session: found.session, agent: found.name };
    const refused = (reason: string) => ({ ...result, started: false, reason });
    try {
      const carnet = store().forSession(found.session);
      if (!runsAgents(carnet, found.session)) {
        return refused(
          found.stopped ? 'its session runs in a terminal: resume it there' : 'already running',
        );
      }
      const resumed = resume(found.id, () => cutMessage(carnet.agents.byId(found.id) ?? found), {
        refusal: all ? () => resumeRefusal(carnet, found.id) : undefined,
        force,
      });
      const { reason, waiting, warning } = await atMost(resumed, within);
      if (reason === STILL_STARTING) followLate(carnet, found, resumed, all);
      // Resume all counted it down: opening its session may have started it already.
      const started = reason === undefined || (all && reason === ALREADY_RUNNING);
      if (started) {
        const agent = carnet.agents.byId(found.id);
        // One closed or down again since it started is told by that.
        if (agent && agent.status !== 'closed' && !agent.stopped) onStarted?.(carnet, agent);
        return { ...result, started, ...(warning ? { warning } : {}) };
      }
      return { ...refused(reason), ...(waiting ? { waiting } : {}) };
    } catch (error) {
      return refused((error as Error).message);
    }
  }

  // within: how long to wait for a start before answering that it is still on its way.
  return async (
    {
      session,
      agents,
      preview,
      force,
    }: {
      session?: string | undefined;
      agents?: readonly string[] | undefined;
      preview?: boolean | undefined;
      force?: boolean | undefined;
    },
    {
      within,
      onStarted,
      only,
      onAnswered,
      paused = false,
    }: Omit<StartOptions, 'force'> & {
      only?: (agent: Agent) => boolean;
      onAnswered?: (agent: Agent) => void;
    } = {},
  ): Promise<MethodResult<'agent.resume'>> => {
    const id = session === undefined ? undefined : resolve(session).session.id;
    if (agents) {
      const { carnet } = resolve(id!);
      const found = agents.map((name) => carnet.agents.require(id!, name));
      return {
        agents: await Promise.all(
          found.map((agent) => one(agent, false, { force, within, onStarted })),
        ),
      };
    }
    const all = resumeAll(store(), id);
    // Orchestrators last: their way back says which agents of the job are still down.
    const take = (only ? all.take.filter(only) : all.take).toSorted(
      (a, b) => Number(a.role === 'orchestrator') - Number(b.role === 'orchestrator'),
    );
    const { leftOut } = all;
    if (preview) {
      const taken = take.map((agent) => ({
        session: agent.session,
        agent: agent.name,
        started: false,
      }));
      return { agents: taken, leftOut };
    }
    const held =
      paused && id !== undefined ? resolve(id).carnet.agents.list(id).filter(pausedOnRequest) : [];
    return {
      agents: await Promise.all([
        ...held.map((agent) => one(agent, false, { within, onStarted })),
        ...take.map((agent) =>
          one(agent, true, { within, onStarted }).finally(() => onAnswered?.(agent)),
        ),
      ]),
      leftOut,
    };
  };
}
