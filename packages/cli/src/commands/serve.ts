import { claudeCode } from '@rucher/carnet';
import { serveCarnet } from '@rucher/carnet/mcp';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';

export function serve(io: Io): void {
  serveCarnet({
    cwd: io.cwd,
    env: io.env,
    sessionId: claudeCode.sessionIdFromEnvironment(io.env),
    afterTool: (carnet, sessionId) => refreshStatusLine(carnet, sessionId, io.env),
  });
}
