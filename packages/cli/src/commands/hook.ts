import {
  CarnetError,
  claudeCode,
  claudeCodeHooks,
  GUARDED_TOOLS,
  guardMainLaunch,
  guardSubagentCall,
  handleSessionEnd,
  handleSessionStart,
  handleStop,
  handleToolStart,
  handleToolUse,
  handleUserPromptSubmit,
  type HookHost,
  LAUNCH_TOOLS,
  openCarnet,
  SUBAGENT_RULES,
  WAITING_TOOL,
} from '@rucher/carnet';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Io } from '../io.ts';
import { installedPlugin, pluginLagNotice } from '../plugin.ts';
import { refreshStatusLine } from '../status-line.ts';

// These payloads follow Claude Code's hook format, the only host with hooks today.
const host: HookHost = claudeCodeHooks;

function runHook(io: Io, run: () => void): number {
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
  use: (carnet: ReturnType<typeof openCarnet>) => void,
): void {
  const carnet = openCarnet({
    cwd: payload.cwd ?? io.cwd,
    env: io.env,
    sessionId: payload.session_id,
  });
  try {
    // The plugin's hooks run in every Claude Code session: only workspace sessions are Rucher's,
    // including known ones whose workspace definition is gone.
    const known = payload.session_id ? carnet.sessions.get(payload.session_id) : undefined;
    if (!carnet.workspace && !known) return;
    use(carnet);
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
    withCarnet(payload, io, (carnet) => {
      carnet.agents.pairSubagent(
        payload.session_id,
        payload.agent_id,
        host.subagentNames(payload),
        payload.agent_type,
      );
    });
    if (host.subagentInheritsContext(payload)) return;
    const hookSpecificOutput = {
      hookEventName: 'SubagentStart',
      additionalContext: SUBAGENT_RULES,
    };
    io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
  });
}

export function subagentStop(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSubagentPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      carnet.agents.stopSubagent(payload.session_id, payload.agent_id, host.subagentNames(payload));
    });
  });
}

export function userPromptSubmit(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parsePromptPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      const plugin = installedPlugin(io.env);
      syncPluginVersion(carnet, payload.session_id, plugin.version);
      handleUserPromptSubmit(carnet, host, payload, { trackTurn: plugin.endsTurns });
    });
  });
}

export function postToolUse(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseToolPayload(stdinText);
    if (payload.agent_id) return;
    withCarnet(payload, io, (carnet) => {
      const plugin = installedPlugin(io.env);
      syncPluginVersion(carnet, payload.session_id, plugin.version);
      const additionalContext = handleToolUse(
        carnet,
        payload,
        {
          RUCHER_MEMORY_MAX_CHARACTERS: io.env.RUCHER_MEMORY_MAX_CHARACTERS,
          RUCHER_MEMORY_HALF_LIFE_DAYS: io.env.RUCHER_MEMORY_HALF_LIFE_DAYS,
        },
        { trackTurn: plugin.endsTurns },
      );
      if (!additionalContext) return;
      const hookSpecificOutput = { hookEventName: 'PostToolUse', additionalContext };
      io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
    });
  });
}

export function sessionEnd(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseSessionEndPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      handleSessionEnd(carnet, payload);
    });
  });
}

// Claude Code's versions and platforms differ on the parent of its per-user folder, so each known
// one is accepted.
function scratchRoots(io: Io): string[] {
  const folder = `claude-${process.getuid?.() ?? 0}`;
  const parents = [
    io.env.CLAUDE_CODE_TMPDIR,
    process.platform === 'win32' ? undefined : '/tmp',
    tmpdir(),
  ].filter((parent): parent is string => Boolean(parent));
  return [...new Set(parents.map((parent) => join(parent, folder)))];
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
  return runHook(io, () => {
    const payload = host.parseToolPayload(stdinText);
    const tool = payload.tool_name ?? '';
    const guarded = Boolean(payload.agent_id) && GUARDED_TOOLS.has(tool);
    const launch = !payload.agent_id && LAUNCH_TOOLS.has(tool);
    // The main agent's writes are never guarded, so only its questions and launches open the database.
    if (!guarded && !launch && (payload.agent_id || tool !== WAITING_TOOL)) return;
    withCarnet(payload, io, (carnet) => {
      const reason = guarded
        ? guardSubagentCall(carnet, payload, scratchRoots(io))
        : launch
          ? guardMainLaunch(carnet, payload)
          : handleToolStart(carnet, payload);
      if (reason) denyToolCall(io, reason);
    });
  });
}

export function stopHook(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = host.parseStopPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      handleStop(carnet, payload);
    });
  });
}
