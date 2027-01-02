import {
  type CarnetStore,
  compactionBrief,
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
import { type GrokBuildHooks, grokBuildHarness } from '@rucher/harness-grok-build';
import { type MainChannel, type RunningServer, startServer } from './server.ts';

export interface RunServerOptions {
  env: NodeJS.ProcessEnv;
  version: string;
  // How this machine runs `rucher`.
  rucher?: readonly string[];
  // The Grok adapter's two scripts, when its package is bundled away from them.
  grokScripts?: { worker: string; hookScript: string };
}

export function hooks(
  store: CarnetStore,
  main: MainChannel,
  // Claude Code's commands reserve nothing on Windows: refusing one there would only cost a call.
  reserves = process.platform !== 'win32',
): ClaudeCodeHooks {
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
        reserves,
      });
    },
    commandNoted: (session, agent, command) => main.noteCommand(session, agent, command),
    postToolUse: (session, agent) =>
      agent === undefined ? main.context(session, 'tool') : main.agentToolDone(agent),
    sessionStart: (id, source, agent) => {
      if (agent !== undefined && (source !== 'compact' || main.compactingAtStart(agent))) {
        return undefined;
      }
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
    preCompact: (session, agent) => {
      if (agent === undefined) return undefined;
      const row = store.forSession(session).agents.byId(agent);
      return row ? compactionBrief(row) : undefined;
    },
    processStarted: (session, agent, pid, mark) => main.processStarted(session, agent, pid, mark),
    // A thread turn owes no agent_done, even once a gesture has set its agent back to work.
    stop: (session, agent) =>
      agent === undefined || main.inThread(agent)
        ? undefined
        : store.forSession(session).agents.stopNudge(agent),
  };
}

function grokHooks(store: CarnetStore, main: MainChannel): GrokBuildHooks {
  const claude = hooks(store, main, true);
  return {
    preToolUse: (call) => claude.preToolUse(call),
    postToolUse: (session, agent) => claude.postToolUse(session, agent),
    processStarted: (session, agent, pid, mark) =>
      claude.processStarted?.(session, agent, pid, mark),
  };
}

// The server as `rucher server run` starts it: the user's Claude Code through the Agent SDK.
export async function runServer(options: RunServerOptions): Promise<RunningServer> {
  const claude = findClaudeCode(options.env);
  return startServer({
    env: options.env,
    version: options.version,
    ...(options.rucher ? { rucher: options.rucher } : {}),
    harness: (store, main) => ({
      ...claudeCodeHarness({ path: claude.path, env: options.env, hooks: hooks(store, main) }),
      history: claudeHistory,
      binary: claudeCodeBinary(claude),
    }),
    otherHarnesses: (store, main) => [
      grokBuildHarness({
        env: options.env,
        hooks: grokHooks(store, main),
        ...options.grokScripts,
      }),
    ],
    history: claudeHistory,
  });
}
