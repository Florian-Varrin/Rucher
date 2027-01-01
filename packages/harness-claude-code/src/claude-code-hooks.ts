import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  HarnessHooks,
  HarnessPromptPayload,
  HarnessSessionEndPayload,
  HarnessSessionPayload,
  HarnessStopPayload,
  HarnessSubagentPayload,
  HarnessToolPayload,
} from '@rucher/core';
import { claudeCodeDialect } from './claude-code-dialect.ts';
import { transcriptTitle } from './claude-code-store.ts';
import { claudeAutoCompactOff, claudeEstimatedCompactAt } from './claude-code-compaction.ts';
import { claudeCompactions, claudeSubagentTail } from './claude-code-usage.ts';

const FORK_NAME_PATTERN = /You are (?:agent|fork) `([^`]+)`/;
const RENDERING_SOURCES = new Set(['startup', 'clear', 'compact', 'fork']);

function payloadObject(json: string): Record<string, unknown> {
  const data = JSON.parse(json) as Record<string, unknown>;
  if (typeof data.session_id !== 'string' || !data.session_id) {
    throw new TypeError('Hook payload has no session_id');
  }
  return data;
}

function text(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' ? value : undefined;
}

// Bash commands are not parsed: their cwd is the only reliable path.
function touchedPath(
  toolName: string | undefined,
  input: unknown,
  cwd: string | undefined,
): string | undefined {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  if (toolName === 'Read' || toolName === 'Edit' || toolName === 'Write') {
    return text(fields, 'file_path');
  }
  if (toolName === 'Grep' || toolName === 'Glob') return text(fields, 'path') ?? cwd;
  if (toolName === 'Bash') return cwd;
  return undefined;
}

function ownTaskDescription(data: Record<string, unknown>, agentId: string): string | undefined {
  const tasks = data.background_tasks;
  if (!Array.isArray(tasks)) return undefined;
  const own = tasks.find(
    (task): task is Record<string, unknown> =>
      typeof task === 'object' && task !== null && (task as Record<string, unknown>).id === agentId,
  );
  return own ? text(own, 'description') : undefined;
}

function effortLevel(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null
    ? text(value as Record<string, unknown>, 'level')
    : undefined;
}

function windowSize(value: unknown): number | undefined {
  const size = (value as { context_window_size?: unknown } | null | undefined)?.context_window_size;
  return typeof size === 'number' && size > 0 ? size : undefined;
}

const PROMPT_LINE_BYTES = 64 * 1024;

// The stop payload names the subagent transcript; earlier hooks only give the main one, beside which
// Claude Code keeps the subagent files from launch.
function subagentTranscript(payload: HarnessSubagentPayload): string | undefined {
  if (payload.agent_transcript_path) return payload.agent_transcript_path;
  if (!payload.transcript_path) return undefined;
  return join(
    dirname(payload.transcript_path),
    payload.session_id,
    'subagents',
    `agent-${payload.agent_id}.jsonl`,
  );
}

function subagentMetadataDescription(transcriptPath: string): string | undefined {
  try {
    const metadata = JSON.parse(
      readFileSync(transcriptPath.replace(/\.jsonl$/, '.meta.json'), 'utf8'),
    ) as Record<string, unknown>;
    return text(metadata, 'description');
  } catch {
    return undefined;
  }
}

function launchedNames(toolInput: Record<string, unknown>): string[] | undefined {
  const prompt = text(toolInput, 'prompt');
  const names = [text(toolInput, 'description'), prompt && FORK_NAME_PATTERN.exec(prompt)?.[1]];
  const found = names.filter((name): name is string => Boolean(name));
  return found.length > 0 ? [...new Set(found)] : undefined;
}

function subagentPromptName(transcriptPath: string): string | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(transcriptPath, 'r');
  } catch {
    return undefined;
  }
  try {
    const buffer = Buffer.alloc(PROMPT_LINE_BYTES);
    const read = readSync(descriptor, buffer, 0, PROMPT_LINE_BYTES, 0);
    const firstLine = buffer.subarray(0, read).toString('utf8').split('\n', 1)[0] ?? '';
    return FORK_NAME_PATTERN.exec(firstLine)?.[1];
  } finally {
    closeSync(descriptor);
  }
}

export const claudeCodeHooks: HarnessHooks = {
  sessionEnv: [
    'CLAUDECODE',
    'CLAUDE_PID',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SSE_PORT',
    // Left on a command, it would pass for a hook.
    'CLAUDE_PROJECT_DIR',
  ],
  configEnv(env) {
    return env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } : {};
  },
  processId(env) {
    const processId = Number(env.CLAUDE_PID);
    return Number.isInteger(processId) && processId > 0 ? processId : null;
  },
  sessionIdFromEnvironment(env) {
    return env.CLAUDE_CODE_SESSION_ID || undefined;
  },
  projectDirectory(env) {
    return env.CLAUDE_PROJECT_DIR || undefined;
  },
  parseSessionPayload(json): HarnessSessionPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      source: text(data, 'source'),
      session_title: text(data, 'session_title'),
      model: text(data, 'model'),
      agent_id: text(data, 'agent_id'),
      agent_type: text(data, 'agent_type'),
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parseStopPayload(json): HarnessStopPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      failed: data.hook_event_name === 'StopFailure',
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parsePromptPayload(json): HarnessPromptPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      session_title: text(data, 'session_title'),
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parseSubagentPayload(json): HarnessSubagentPayload {
    const data = payloadObject(json);
    const agentId = text(data, 'agent_id');
    if (!agentId) throw new TypeError('Hook payload has no agent_id');
    return {
      session_id: data.session_id as string,
      agent_id: agentId,
      agent_type: text(data, 'agent_type'),
      cwd: text(data, 'cwd'),
      description: ownTaskDescription(data, agentId),
      agent_transcript_path: text(data, 'agent_transcript_path'),
      stop_hook_active: data.stop_hook_active === true,
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parseSessionEndPayload(json): HarnessSessionEndPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      reason: text(data, 'reason'),
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parseToolPayload(json): HarnessToolPayload {
    const data = payloadObject(json);
    const toolName = text(data, 'tool_name');
    const cwd = text(data, 'cwd');
    const toolInput =
      typeof data.tool_input === 'object' && data.tool_input !== null
        ? (data.tool_input as Record<string, unknown>)
        : {};
    return {
      session_id: data.session_id as string,
      cwd,
      tool_name: toolName,
      agent_id: text(data, 'agent_id'),
      agent_type: text(data, 'agent_type'),
      transcript_path: text(data, 'transcript_path'),
      path: touchedPath(toolName, data.tool_input, cwd),
      call: toolName ? claudeCodeDialect.toolCall(toolName, data.tool_input, cwd) : undefined,
      launched_names: launchedNames(toolInput),
      effort: effortLevel(data.effort),
      launch_model: text(toolInput, 'model'),
      launch_effort: text(toolInput, 'effort'),
      context_window: windowSize(data.context_window),
    };
  },
  subagentInheritsContext(payload) {
    return payload.agent_type === 'fork';
  },
  // The system prompt is rendered again on these sources and kept as is on resume.
  rendersSystemPrompt(source) {
    return RENDERING_SOURCES.has(source);
  },
  subagentNames(payload) {
    const transcript = subagentTranscript(payload);
    const candidates = [
      payload.description,
      transcript && subagentMetadataDescription(transcript),
      transcript && subagentPromptName(transcript),
    ];
    return [...new Set(candidates.filter((name): name is string => Boolean(name)))];
  },
  subagentCompactions(payload) {
    const transcript = subagentTranscript(payload);
    return transcript ? claudeCompactions(transcript, payload.agent_id) : [];
  },
  subagentTail(payload) {
    const transcript = subagentTranscript(payload);
    return transcript ? claudeSubagentTail(transcript, payload.agent_id) : { compactions: [] };
  },
  estimatedCompactAt: claudeEstimatedCompactAt,
  autoCompactOff: claudeAutoCompactOff,
  // `/rename` fires no hook of its own; the next prompt carries the new title.
  promptTitle(payload) {
    return (
      payload.session_title ??
      (payload.transcript_path ? transcriptTitle(payload.transcript_path) : undefined)
    );
  },
};
