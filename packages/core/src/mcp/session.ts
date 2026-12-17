import { RucherError } from '@rucher/protocol';
import type { Agent } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { DEFAULT_INTERFACE, type Interface, interfaceById } from '../harnesses/registry.ts';

const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionResolverOptions {
  carnet: Carnet;
  env?: NodeJS.ProcessEnv | undefined;
  ppid?: number | undefined;
  cwd?: string | undefined;
  iface?: Interface | undefined;
}

export interface ResolveOptions {
  // A read never creates nor touches a session row: an unknown id reads as empty.
  write?: boolean | undefined;
}

export interface SessionResolver {
  resolve(override?: string, options?: ResolveOptions): string;
  // The agent a server-launched process is bound to, from RUCHER_AGENT_ID.
  boundAgent(): Agent | undefined;
}

export function createSessionResolver({
  carnet,
  env = process.env,
  ppid = process.ppid,
  cwd = process.cwd(),
  iface = interfaceById(DEFAULT_INTERFACE),
}: SessionResolverOptions): SessionResolver {
  // Only RUCHER_AGENT_ID marks an injected identity: in interactive mode RUCHER_SESSION_ID is the
  // launcher's session (a fork's parent, a stale id after a resume).
  function boundAgent(): Agent | undefined {
    const agentId = env.RUCHER_AGENT_ID;
    if (!agentId) return undefined;
    const sessionId = env.RUCHER_SESSION_ID;
    const agent = carnet.agents.byId(Number(agentId));
    if (!sessionId || !agent || agent.session !== sessionId || agent.status === 'closed') {
      throw new RucherError(
        'AGENT_BOUND',
        `RUCHER_AGENT_ID ${agentId} names no open agent of session ${sessionId ?? '(unset)'}`,
      );
    }
    return agent;
  }

  // Not cached: after --continue or the resume picker, the server env keeps a provisional
  // startup id, and the hook that records the real one can arrive after the server starts.
  function resolveOwn(write: boolean): string {
    const bound = boundAgent();
    if (bound) return bound.session;
    const hooked = carnet.sessions.byHarnessProcess(iface.id, ppid);
    if (hooked) return hooked.id;
    const fromEnvironment = iface.hooks?.sessionIdFromEnvironment(env);
    if (fromEnvironment) {
      return write ? carnet.sessions.ensure(fromEnvironment, cwd).id : fromEnvironment;
    }
    throw new RucherError(
      'NO_SESSION',
      `Cannot tell which ${iface.displayName} session this is: start it with rucher, or install the rucher SessionStart hook`,
    );
  }

  function resolveOverride(override: string, write: boolean): string {
    try {
      return carnet.sessions.find(override).id;
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
      // A full session id the hook never recorded still gets its row.
      if (FULL_ID.test(override)) {
        return write ? carnet.sessions.ensure(override, cwd).id : override;
      }
      throw error;
    }
  }

  return {
    resolve(override, { write = false } = {}) {
      const id = override ? resolveOverride(override, write) : resolveOwn(write);
      if (write) carnet.sessions.touch(id);
      return id;
    },
    boundAgent,
  };
}
