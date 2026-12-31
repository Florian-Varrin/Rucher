import { RucherError } from '@rucher/protocol';
import {
  AGENT_BRIEF_HINT,
  compactionReminder,
  hasSpecs,
  contextSettings,
  contextWarning,
  forkStartContext,
  handleSessionEnd,
  handleSessionStart,
  handleStop,
  handleToolStart,
  handleToolUse,
  handleUserPromptSubmit,
  type HarnessHooks,
  type HarnessToolPayload,
  launches,
  mainLaunchVerdict,
  openCarnet,
  openResolvedCarnet,
  pairsByFallback,
  pastCompactAbove,
  resolveWorkspace,
  runRefusal,
  type WorkspaceResolution,
  scratchRoots,
  SUBAGENT_RULES,
  type SubagentTail,
  subagentVerdict,
  writesOrRuns,
  type Workspace,
} from '@rucher/core';
import {
  claudeCode,
  claudeCodeHooks,
  claudeTranscriptUsage,
  withoutWrapper,
} from '@rucher/harness-claude-code';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';
import { takeUpdateNotice } from '../update-notice.ts';

// These payloads follow Claude Code's hook format, the only harness with hooks today.
const hooks: HarnessHooks = claudeCodeHooks;

function runHook(io: Io, run: () => void): number {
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
    const subagent = payload.agent_id;
    if (subagent) {
      if (payload.source === 'compact') remindSubagent(payload, subagent, io);
      return;
    }
    withCarnet(payload, io, (carnet) => {
      const { additionalContext, notices } = handleSessionStart(carnet, payload, {
        interface: claudeCode.id,
        processId: hooks.processId(io.env),
        RUCHER_PURGE_DAYS: io.env.RUCHER_PURGE_DAYS,
        RUCHER_HOME: io.env.RUCHER_HOME,
        RUCHER_SESSION_ID: io.env.RUCHER_SESSION_ID,
        RUCHER_PROMPT_VERSION: io.env.RUCHER_PROMPT_VERSION,
        harnessEnv: hooks.configEnv(io.env),
      });
      for (const notice of notices) io.stderr(`${notice}\n`);
      if (additionalContext) sessionStartContext(io, additionalContext);
    });
  });
}

function sessionStartContext(io: Io, additionalContext: string): void {
  const hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext };
  io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
}

function remindSubagent(
  payload: ReturnType<HarnessHooks['parseSessionPayload']>,
  agentId: string,
  io: Io,
): void {
  // A helper named like an agent must neither read its line nor take its pairing.
  if (!pairsByFallback(payload.agent_type)) return;
  withCarnet(payload, io, (carnet) => {
    const names = subagentToolNames({ ...payload, agent_id: agentId });
    const agent = carnet.agents.confirmSubagent(payload.session_id, agentId, names);
    if (!agent || agent.status === 'closed') return;
    const specs = hasSpecs(carnet, agent.session, agent.name);
    sessionStartContext(io, compactionReminder(carnet.workspace, agent, specs));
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
        const names = hooks.subagentNames(payload);
        const nudge = payload.stop_hook_active
          ? undefined
          : carnet.agents.nudgeSubagent(payload.session_id, payload.agent_id, names);
        if (nudge) {
          io.stdout(`${JSON.stringify({ decision: 'block', reason: nudge })}\n`);
        } else {
          const transcript = payload.agent_transcript_path;
          carnet.agents.stopSubagent(
            payload.session_id,
            payload.agent_id,
            names,
            transcript ? claudeTranscriptUsage(transcript) : undefined,
          );
        }
        // Catches the compactions no tool call's tail showed.
        if (!pairsByFallback(payload.agent_type)) return;
        const compactions = hooks.subagentCompactions(payload);
        const agent =
          compactions.length &&
          carnet.agents.byHarnessAgentId(payload.session_id, payload.agent_id);
        if (agent) carnet.events.compacted(agent, compactions);
      },
      { sweep: true },
    );
  });
}

// The human reads the update notice too: only they can restart the session.
function tellMain(io: Io, hookEventName: string, context?: string): void {
  const systemMessage = takeUpdateNotice(io.env);
  const additionalContext = [systemMessage, context].filter(Boolean).join('\n\n');
  if (!additionalContext) return;
  const hookSpecificOutput = { hookEventName, additionalContext };
  io.stdout(`${JSON.stringify({ systemMessage, hookSpecificOutput })}\n`);
}

export function userPromptSubmit(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parsePromptPayload(stdinText);
    withCarnet(
      payload,
      io,
      (carnet) => {
        handleUserPromptSubmit(carnet, hooks, payload);
        tellMain(io, 'UserPromptSubmit', carnet.discussions.reminder(payload.session_id));
      },
      { sweep: true },
    );
  });
}

export function postToolUse(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parseToolPayload(stdinText);
    if (payload.agent_id) {
      watchSubagentContext(payload, payload.agent_id, io);
      return;
    }
    withCarnet(payload, io, (carnet) => {
      handleToolUse(carnet, payload);
      tellMain(io, 'PostToolUse');
    });
  });
}

function watchSubagentContext(payload: HarnessToolPayload, agentId: string, io: Io): void {
  if (!pairsByFallback(payload.agent_type)) return;
  const tail = hooks.subagentTail({
    session_id: payload.session_id,
    agent_id: agentId,
    transcript_path: payload.transcript_path,
  });
  const near = nearCompaction(payload, tail, io);
  if (!near && !tail.compactions.length) return;
  withCarnet(payload, io, (carnet) => {
    const names = subagentToolNames(payload);
    const agent = carnet.agents.confirmSubagent(payload.session_id, agentId, names);
    if (!agent) return;
    // First, so a compaction the tail holds is not taken for one that follows the warning.
    if (tail.compactions.length) carnet.events.compacted(agent, tail.compactions);
    // Past its hand-in, an agent is not told to go on.
    const atWork = agent.status === 'running' || agent.status === 'discussing';
    if (!near || !atWork || agent.pendingStatus) return;
    if (!carnet.events.contextWarned(agent)) return;
    const additionalContext = contextWarning(carnet.workspace, agent);
    if (!additionalContext) return;
    const hookSpecificOutput = { hookEventName: 'PostToolUse', additionalContext };
    io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
  });
}

// Against an estimated threshold: nothing here is a measure to show.
function nearCompaction(payload: HarnessToolPayload, tail: SubagentTail, io: Io): boolean {
  const { context_window: window, cwd = io.cwd } = payload;
  if (!window || tail.context === undefined) return false;
  const project = hooks.projectDirectory(io.env) ?? cwd;
  const compactAt = hooks.estimatedCompactAt(window, io.env, project, tail.model);
  const { compactAbove } = contextSettings({ env: io.env, workspace: workspaceByFiles(cwd, io) });
  return (
    pastCompactAbove(tail.context, compactAt, compactAbove) &&
    !hooks.autoCompactOff(io.env, project)
  );
}

// Without the database, a workspace the environment misnames is not found through the session.
function workspaceByFiles(cwd: string, io: Io): Workspace | null {
  try {
    return resolveWorkspace({ cwd, env: io.env, tolerant: true }).workspace;
  } catch (error) {
    if (error instanceof RucherError) return null;
    throw error;
  }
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

function subagentToolNames(
  payload: Pick<HarnessToolPayload, 'session_id' | 'agent_id' | 'transcript_path'>,
): string[] {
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

// A terminal session has no server to ask for points: the command runs alone, and Claude Code's
// own rules judge it.
function unwrapToolCall(io: Io, stdinText: string): void {
  const { tool_name: tool, tool_input: input } = JSON.parse(stdinText) as {
    tool_name?: string;
    tool_input?: unknown;
  };
  const output = withoutWrapper(tool ?? '', input);
  if (!('hookSpecificOutput' in output)) return;
  if (!('updatedInput' in output.hookSpecificOutput)) {
    io.stdout(`${JSON.stringify(output)}\n`);
    return;
  }
  const additionalContext =
    'rucher run: no server to ask in this session, so the command starts without waiting.';
  const hookSpecificOutput = { ...output.hookSpecificOutput, additionalContext };
  io.stdout(`${JSON.stringify({ hookSpecificOutput })}\n`);
}

export function preToolUse(stdinText: string, io: Io): number {
  return runHook(io, () => {
    const payload = hooks.parseToolPayload(stdinText);
    const { call } = payload;
    if (!call) return;
    const refused = call.command ? runRefusal(call.command, []) : undefined;
    if (refused) return denyToolCall(io, refused.reason);
    const guarded = Boolean(payload.agent_id) && writesOrRuns(call);
    const launch = !payload.agent_id && launches(call);
    // The main agent's writes are never guarded, so only its questions and launches open the database.
    if (!guarded && !launch && (payload.agent_id || call.action !== 'question')) {
      return unwrapToolCall(io, stdinText);
    }
    let denied = false;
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
        if (verdict.allow) return;
        denied = true;
        denyToolCall(io, verdict.reason);
      },
      { guard: guarded || launch },
    );
    if (!denied) unwrapToolCall(io, stdinText);
  });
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
