import { type CarnetStore, guardServerCall, sessionContext } from '@rucher/core';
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

function hooks(store: CarnetStore): ClaudeCodeHooks {
  return {
    preToolUse: ({ session, agent, tool, input, cwd, roots, access }) =>
      guardServerCall(store.forSession(session), {
        session,
        agent,
        tool,
        input,
        cwd,
        roots,
        access,
      }),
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
      claudeCodeHarness({ path: claude.path, env: options.env, hooks: hooks(store) }),
    history: claudeHistory,
  });
}
