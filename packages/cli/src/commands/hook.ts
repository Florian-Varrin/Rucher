import { RucherError } from '@rucher/protocol';
import {
  AGENT_BRIEF_HINT,
  forkStartContext,
  GUARDED_TOOLS,
  handleSessionEnd,
  handleSessionStart,
  handleStop,
  handleToolStart,
  handleToolUse,
  handleUserPromptSubmit,
  type HarnessHooks,
  type HarnessToolPayload,
  LAUNCH_TOOLS,
  mainLaunchVerdict,
  openCarnet,
  openResolvedCarnet,
  type WorkspaceResolution,
  scratchRoots,
  SUBAGENT_RULES,
  subagentVerdict,
  WAITING_TOOL,
} from '@rucher/core';
import { claudeCode, claudeCodeHooks, claudeTranscriptUsage } from '@rucher/harness-claude-code';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';

// These payloads follow Claude Code's hook format, the only harness with hooks today.
const hooks: HarnessHooks = claudeCodeHooks;

// A server-launched agent's hooks would act on the launcher's session: the server tracks it. The
// write guard still runs, so its protection never rests on an env var.
function runHook(io: Io, run: () => void, { guard = false }: { guard?: boolean } = {}): number {
  if (io.env.RUCHER_AGENT_ID && !guard) return 0;
  try {
    run();
  } catch (error) {
    if (error instanceof RucherError && error.code === 'NO_WORKSPACE') return 0;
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
    // Only workspace sessions are Rucher's, including known ones whose workspace definition is
    // gone. The guard also runs when a named workspace can't be read, so a broken file never lets
    // an agent's writes or a plan launch through.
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

export function sessionStart(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parseSessionPayload(stdinText);
    withCarnet(payload, io, (carnet) => {
      const { additionalContext, notices } = handleSessionStart(carnet, payload, {
        interface: claudeCode.id,
        processId: hooks.processId(io.env),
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
      if (additionalContext) {
        const hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext };
        io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
      }
    });
  });
}

export function subagentStart(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parseSubagentPayload(stdinText);
    let contract: string | undefined;
    withCarnet(payload, io, (carnet) => {
      const names = hooks.subagentNames(payload);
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
    const inherits = hooks.subagentInheritsContext(payload);
    if (inherits && !contract) return;
    const additionalContext = inherits ? contract : SUBAGENT_RULES;
    const hookSpecificOutput = { hookEventName: 'SubagentStart', additionalContext };
    io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
  });
}

export function subagentStop(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parseSubagentPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        const transcript = payload.agent_transcript_path;
        carnet.agents.stopSubagent(
          payload.session_id,
          payload.agent_id,
          hooks.subagentNames(payload),
          transcript ? claudeTranscriptUsage(transcript) : undefined,
        );
      },
      { sweep: true },
    );
  });
}

export function userPromptSubmit(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parsePromptPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        handleUserPromptSubmit(carnet, hooks, payload);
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
    const payload = hooks.parseToolPayload(stdinText);
    if (payload.agent_id) return;
    withCarnet(payload, io, (carnet) => {
      handleToolUse(carnet, payload);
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
    const payload = hooks.parseSessionEndPayload(stdinText);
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

function subagentToolNames(payload: HarnessToolPayload): string[] {
  if (!payload.agent_id) return [];
  return hooks.subagentNames({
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
      const payload = hooks.parseToolPayload(stdinText);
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
    const payload = hooks.parseStopPayload(stdinText);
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
