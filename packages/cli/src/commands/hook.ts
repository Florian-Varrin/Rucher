import {
  AGENT_BRIEF_HINT,
  CarnetError,
  claudeCode,
  claudeCodeHooks,
  claudeTranscriptUsage,
  forkStartContext,
  GUARDED_TOOLS,
  handleSessionEnd,
  handleSessionStart,
  handleStop,
  handleToolStart,
  handleToolUse,
  handleUserPromptSubmit,
  type HookHost,
  type HostToolPayload,
  LAUNCH_TOOLS,
  mainLaunchVerdict,
  openCarnet,
  openResolvedCarnet,
  type WorkspaceResolution,
  scratchRoots,
  SUBAGENT_RULES,
  subagentVerdict,
  WAITING_TOOL,
} from '@rucher/carnet';
import type { Io } from '../io.ts';
import { installedPlugin, pluginLagNotice } from '../plugin.ts';
import { refreshStatusLine } from '../status-line.ts';

// These payloads follow Claude Code's hook format, the only host with hooks today.
const host: HookHost = claudeCodeHooks;

// A server-launched agent's hooks would act on the launcher's session: the server tracks it. The
// write guard still runs, so its protection never rests on an env var.
function runHook(io: Io, run: () => void, { guard = false }: { guard?: boolean } = {}): number {
  if (io.env.RUCHER_AGENT_ID && !guard) return 0;
  try {
    run();
  } catch (error) {
    if (error instanceof CarnetError && error.code === 'NO_WORKSPACE') return 0;
    io.stderr(`rucher hook: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return 0;
}

function withCarnet(
  payload: { cwd?: string | undefined; session_id?: string | undefined },
  io: Io,
  use: (carnet: ReturnType<typeof openCarnet>, resolution: WorkspaceResolution) => void,
  { guard = false, sweep = false }: { guard?: boolean; sweep?: boolean } = {},
): void {
  const { carnet, resolution } = openResolvedCarnet({
    cwd: payload.cwd ?? io.cwd,
    env: io.env,
    sessionId: payload.session_id,
    tolerant: true,
  });
  try {
    // The plugin's hooks run in every Claude Code session: only workspace sessions are Rucher's,
    // including known ones whose workspace definition is gone. The guard also runs when a named
    // workspace can't be read, so a broken file never lets an agent's writes or a plan launch through.
    const known = payload.session_id ? carnet.sessions.get(payload.session_id) : undefined;
    const named = resolution.origin === 'option' || resolution.origin === 'env';
    if (!carnet.workspace && !known && !(guard && named)) return;
    use(carnet, resolution);
    if (sweep && payload.session_id) carnet.agents.sweepOverdue(payload.session_id);
    if (payload.session_id) refreshStatusLine(carnet, payload.session_id, io.env);
  } finally {
    carnet.close();
  }
}

// /reload-plugins fires no SessionStart, so later hooks catch the plugin version up.
function syncPluginVersion(
  carnet: ReturnType<typeof openCarnet>,
  sessionId: string,
  version: string | null,
): void {
  if (!version) return;
  const session = carnet.sessions.get(sessionId);
  if (session && session.pluginVersion !== version) {
    carnet.sessions.recordPluginVersion(sessionId, version);
  }
}

export function sessionStart(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSessionPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      const { additionalContext, notices } = handleSessionStart(carnet, payload, {
        host: claudeCode.id,
        processId: host.processId(io.env),
        RUCHER_PURGE_DAYS: io.env.RUCHER_PURGE_DAYS,
        RUCHER_HOME: io.env.RUCHER_HOME,
        RUCHER_SESSION_ID: io.env.RUCHER_SESSION_ID,
        RUCHER_SESSION_KIND: io.env.RUCHER_SESSION_KIND,
        RUCHER_SESSION_NAME: io.env.RUCHER_SESSION_NAME,
        RUCHER_PROMPT_VERSION: io.env.RUCHER_PROMPT_VERSION,
        RUCHER_MEMORY_MAX_CHARACTERS: io.env.RUCHER_MEMORY_MAX_CHARACTERS,
        RUCHER_MEMORY_HALF_LIFE_DAYS: io.env.RUCHER_MEMORY_HALF_LIFE_DAYS,
        CLAUDE_CONFIG_DIR: io.env.CLAUDE_CONFIG_DIR,
      });
      for (const notice of notices) io.stderr(`${notice}\n`);
      const { version } = installedPlugin(io.env);
      carnet.sessions.recordPluginVersion(payload.session_id, version);
      const lag = pluginLagNotice(version);
      const context = [additionalContext, lag].filter(Boolean).join('\n\n');
      if (context) {
        const hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: context };
        io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
      }
    });
  });
}

export function subagentStart(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSubagentPayload(stdinText);
    let contract: string | undefined;
    withCarnet(payload, io, (carnet) => {
      const names = host.subagentNames(payload);
      const agent = carnet.agents.pairSubagent(
        payload.session_id,
        payload.agent_id,
        names,
        payload.agent_type,
      );
      if (!agent) return;
      const guessed =
        !names.includes(agent.name) && carnet.agents.fallbackCandidates(payload.session_id) > 0;
      contract = guessed ? AGENT_BRIEF_HINT : forkStartContext(agent);
    });
    const inherits = host.subagentInheritsContext(payload);
    if (inherits && !contract) return;
    const additionalContext = inherits ? contract : SUBAGENT_RULES;
    const hookSpecificOutput = { hookEventName: 'SubagentStart', additionalContext };
    io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
  });
}

export function subagentStop(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSubagentPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        const transcript = payload.agent_transcript_path;
        carnet.agents.stopSubagent(
          payload.session_id,
          payload.agent_id,
          host.subagentNames(payload),
          transcript ? claudeTranscriptUsage(transcript) : undefined,
        );
      },
      { sweep: true },
    );
  });
}

export function userPromptSubmit(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parsePromptPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        const plugin = installedPlugin(io.env);
        syncPluginVersion(carnet, payload.session_id, plugin.version);
        handleUserPromptSubmit(carnet, host, payload, { trackTurn: plugin.endsTurns });
        const additionalContext = carnet.discussions.reminder(payload.session_id);
        if (additionalContext) {
          const hookSpecificOutput = { hookEventName: 'UserPromptSubmit', additionalContext };
          io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
        }
      },
      { sweep: true },
    );
  });
}

export function postToolUse(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseToolPayload(stdinText);
    if (payload.agent_id) return;
    withCarnet(payload, io, (carnet) => {
      const plugin = installedPlugin(io.env);
      syncPluginVersion(carnet, payload.session_id, plugin.version);
      handleToolUse(carnet, payload, { trackTurn: plugin.endsTurns });
    });
  });
}

// Search must never cost the hook its main work, so its failure is only reported.
function indexForSearch(
  carnet: ReturnType<typeof openCarnet>,
  payload: { session_id: string; transcript_path?: string | undefined },
  io: Io,
): void {
  try {
    carnet.search.index(payload.session_id, { transcriptPath: payload.transcript_path });
  } catch (error) {
    io.stderr(
      `rucher hook: search index: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

export function sessionEnd(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSessionEndPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        handleSessionEnd(carnet, payload);
        indexForSearch(carnet, payload, io);
      },
      { sweep: true },
    );
  });
}

function subagentToolNames(payload: HostToolPayload): string[] {
  if (!payload.agent_id) return [];
  return host.subagentNames({
    session_id: payload.session_id,
    agent_id: payload.agent_id,
    transcript_path: payload.transcript_path,
  });
}

function denyToolCall(io: Io, reason: string): void {
  const hookSpecificOutput = {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  };
  io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
}

export function preToolUse(stdinText: string, io: Io): number {
  return runHook(
    io,
    () => {
      const payload = host.parseToolPayload(stdinText);
      const tool = payload.tool_name ?? '';
      const guarded = Boolean(payload.agent_id) && GUARDED_TOOLS.has(tool);
      const launch = !payload.agent_id && LAUNCH_TOOLS.has(tool);
      if (io.env.RUCHER_AGENT_ID && !guarded) return;
      // The main agent's writes are never guarded, so only its questions and launches open the database.
      if (!guarded && !launch && (payload.agent_id || tool !== WAITING_TOOL)) return;
      withCarnet(
        payload,
        io,
        (carnet, resolution) => {
          if (!guarded && !launch) {
            handleToolStart(carnet, payload);
            return;
          }
          const namedUnreadable =
            !carnet.workspace && (resolution.origin === 'option' || resolution.origin === 'env');
          const verdict = guarded
            ? subagentVerdict(
                carnet,
                payload,
                scratchRoots(io.env),
                subagentToolNames(payload),
                namedUnreadable,
              )
            : mainLaunchVerdict(carnet, payload, namedUnreadable);
          if (!verdict.allow) denyToolCall(io, verdict.reason);
        },
        { guard: guarded || launch },
      );
    },
    { guard: true },
  );
}

export function stopHook(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseStopPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        handleStop(carnet, payload);
        indexForSearch(carnet, payload, io);
      },
      { sweep: true },
    );
  });
}
