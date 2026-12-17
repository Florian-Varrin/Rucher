import { claudeCodeHooks } from '@rucher/harness-claude-code';
import { serveCarnet } from '@rucher/mcp';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';

export function runMcp(io: Io): void {
  serveCarnet({
    cwd: io.cwd,
    env: io.env,
    sessionId: claudeCodeHooks.sessionIdFromEnvironment(io.env),
    afterTool: (carnet, sessionId) => refreshStatusLine(carnet, sessionId, io.env),
  });
}
