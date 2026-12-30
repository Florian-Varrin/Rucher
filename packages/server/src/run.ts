import {
  type CarnetStore,
  compactionReminder,
  hasSpecs,
  guardServerCall,
  sessionContext,
} from '@rucher/core';
import {
  claudeCodeBinary,
  claudeCodeHarness,
  type ClaudeCodeHooks,
  claudeHistory,
  findClaudeCode,
} from '@rucher/harness-claude-code/sdk';
import { type MainChannel, type RunningServer, startServer } from './server.ts';

export interface RunServerOptions {
  env: NodeJS.ProcessEnv;
  version: string;
}

export function hooks(store: CarnetStore, main: MainChannel): ClaudeCodeHooks {
  return {
    preToolUse: ({ session, agent, tool, input, cwd, access, fenced }) => {
      // Its hand in still passes: it is short, and ends the work.
      if (agent !== undefined && !tool.startsWith('mcp__rucher') && main.agentPausing(agent)) {
        const reason = 'The server is pausing you for the computer: start nothing now.';
        return { decision: 'deny', reason };
      }
      return guardServerCall(store.forSession(session), {
        session,
        agent,
        tool,
        input,
        cwd,
        access,
        fenced,
      });
    },
    postToolUse: (session, agent) =>
      agent === undefined ? main.context(session, 'tool') : main.agentToolDone(agent),
    sessionStart: (id, source, agent) => {
      if (agent !== undefined && source !== 'compact') return undefined;
      const carnet = store.forSession(id);
      if (agent !== undefined) {
        const row = carnet.agents.byId(agent);
        const specs = row && hasSpecs(carnet, row.session, row.name);
        return row && compactionReminder(carnet.workspace, row, specs);
      }
      const queued = source === 'compact' ? main.context(id, 'compaction') : undefined;
      const parts = sessionContext(carnet, carnet.sessions.require(id), source, queued?.length);
      if (queued) parts.push(queued);
      return parts.length > 0 ? parts.join('\n\n') : undefined;
    },
    processStarted: (session, agent, pid, mark) => main.processStarted(session, agent, pid, mark),
    // A thread turn owes no agent_done, even once a gesture has set its agent back to work.
    stop: (session, agent) =>
      agent === undefined || main.inThread(agent)
        ? undefined
        : store.forSession(session).agents.stopNudge(agent),
  };
}

// The server as `rucher server run` starts it: the user's Claude Code through the Agent SDK.
export async function runServer(options: RunServerOptions): Promise<RunningServer> {
  const claude = findClaudeCode(options.env);
  return startServer({
    env: options.env,
    version: options.version,
    harness: (store, main) => ({
      ...claudeCodeHarness({ path: claude.path, env: options.env, hooks: hooks(store, main) }),
      history: claudeHistory,
      binary: claudeCodeBinary(claude),
    }),
    history: claudeHistory,
  });
}
