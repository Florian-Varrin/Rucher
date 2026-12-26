import { RucherError } from '@rucher/protocol';
import { type Agent, sanitizeNote } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { DEFAULT_INTERFACE, type Interface, interfaceById } from '../harnesses/registry.ts';
import { bindLead } from './lead.ts';
import type { ToolDefinition } from './tools.ts';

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
  // Checks a tool call against the bound agent and fills its omitted agent argument.
  bind(tool: ToolDefinition, args: Record<string, unknown>): void;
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

  // A server-launched agent acts only as itself: a name or agent argument must be its own, and an
  // omitted agent on a write is this agent, not the main.
  function bind(tool: ToolDefinition, args: Record<string, unknown>): void {
    const bound = boundAgent();
    if (!bound) {
      if (identity && tool.caller === 'agent') {
        throw new RucherError('AGENT_BOUND', `${tool.name} is for an agent, not the main`);
      }
      return;
    }
    if (bound.role === 'orchestrator') return bindLead(carnet, bound, tool, args);
    if (tool.caller === 'main') {
      throw new RucherError('AGENT_BOUND', `${tool.name} is for the main agent, not ${bound.name}`);
    }
    for (const key of ['name', 'agent']) {
      const value = args[key];
      if (typeof value === 'string' && sanitizeNote(value) !== bound.name) {
        throw new RucherError('AGENT_BOUND', `${bound.name} can only act as itself, not ${value}`);
      }
    }
    if (tool.access === 'write' && 'agent' in tool.schema.shape && args.agent === undefined) {
      args.agent = bound.name;
    }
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
      const id = carnet.sessions.find(override).id;
      const bound = boundAgent();
      if (bound && id !== bound.session) {
        throw new RucherError('AGENT_BOUND', `${bound.name} can only reach its own session`);
      }
      return id;
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
      // A full session id the hook never recorded still gets its row; a token's caller only
      // reaches sessions the server knows.
      if (FULL_ID.test(override) && !identity) {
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
    bind,
  };
}
