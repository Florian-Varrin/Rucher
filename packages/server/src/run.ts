import {
  agentCallContext,
  type CarnetStore,
  checkToolCall,
  scratchRoots,
  sessionContext,
  toolCallOf,
} from '@rucher/core';
import {
  claudeCodeHarness,
  type ClaudeCodeHooks,
  claudeHistory,
  findClaudeCode,
} from '@rucher/harness-claude-code/sdk';
import { type RunningServer, startServer } from './server.ts';

export interface RunServerOptions {
  env: NodeJS.ProcessEnv;
  version: string;
}

function hooks(store: CarnetStore, env: NodeJS.ProcessEnv): ClaudeCodeHooks {
  return {
    preToolUse: ({ session, agent, tool, input, cwd, roots, access }) => {
      const call = toolCallOf(tool, input, cwd);
      if (agent !== undefined) {
        // Read from its row on each call, so a promotion moves the fence at once.
        const fence = agentCallContext(store.forSession(session), agent);
        const verdict = checkToolCall(fence.access, call, fence.context);
        return verdict.allow ? undefined : verdict.reason;
      }
      const verdict = checkToolCall(access, call, {
        label: 'the Rucher server',
        scratchRoots: scratchRoots(env),
        roots,
      });
      return verdict.allow ? undefined : verdict.reason;
    },
    postToolUse: () => undefined,
    sessionStart: (id, source, agent) => {
      if (agent !== undefined) return undefined;
      const carnet = store.forSession(id);
      const parts = sessionContext(carnet, carnet.sessions.require(id), source);
      return parts.length > 0 ? parts.join('\n\n') : undefined;
    },
  };
}

// The server as `rucher server run` starts it: the user's Claude Code through the Agent SDK.
export async function runServer(options: RunServerOptions): Promise<RunningServer> {
  const claude = findClaudeCode(options.env);
  return startServer({
    env: options.env,
    version: options.version,
    harnessStatus: { id: 'claude-code', ...claude },
    harness: (store) =>
      claudeCodeHarness({ path: claude.path, env: options.env, hooks: hooks(store, options.env) }),
    history: claudeHistory,
  });
}
