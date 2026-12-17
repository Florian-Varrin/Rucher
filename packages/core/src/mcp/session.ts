import { RucherError } from '@rucher/protocol';
import type { Agent } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { DEFAULT_INTERFACE, type Interface, interfaceById } from '../harnesses/registry.ts';

const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Who calls, as the server knows it from the caller's token: a main has no agent.
export interface CallerIdentity {
  session: string;
  agent: number | null;
}

export interface SessionResolverOptions {
  carnet: Carnet;
  identity?: CallerIdentity | undefined;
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
  // The agent the caller's identity binds it to.
  boundAgent(): Agent | undefined;
}

export function createSessionResolver({
  carnet,
  env = process.env,
  ppid = process.ppid,
  cwd = process.cwd(),
  iface = interfaceById(DEFAULT_INTERFACE),
  identity,
}: SessionResolverOptions): SessionResolver {
  function boundAgent(): Agent | undefined {
    if (identity?.agent == null) return undefined;
    const agent = carnet.agents.byId(identity.agent);
    if (!agent || agent.session !== identity.session || agent.status === 'closed') {
      throw new RucherError(
        'AGENT_BOUND',
        `Agent ${identity.agent} is no open agent of session ${identity.session}`,
      );
    }
    return agent;
  }

  // Not cached: after --continue or the resume picker, the server env keeps a provisional
  // startup id, and the hook that records the real one can arrive after the server starts.
  function resolveOwn(write: boolean): string {
    if (identity) return boundAgent()?.session ?? identity.session;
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
