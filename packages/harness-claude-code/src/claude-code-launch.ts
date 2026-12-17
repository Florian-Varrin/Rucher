import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LaunchPlan } from '@rucher/core';
import type { HarnessLaunch, LiveSession } from '@rucher/core';
import {
  claudeProjectFolder,
  continuesConversation,
  projectsDirectory,
} from './claude-code-store.ts';
import { readClaudeTranscript } from './claude-code-transcript.ts';
import { claudeLastContext, claudeTranscriptUsage } from './claude-code-usage.ts';

function modeArguments(plan: LaunchPlan): string[] {
  if (plan.mode === 'fork') {
    return ['--resume', plan.parentId ?? '', '--fork-session', '--session-id', plan.sessionId];
  }
  if (plan.mode === 'resume') return ['--resume', plan.sessionId];
  return ['--session-id', plan.sessionId];
}

const AGENTS_TIMEOUT_MILLISECONDS = 3000;

// `claude agents --json` lists the live sessions, interactive and background; its shape is not a
// documented contract, so anything unexpected reads as not live.
export function claudeLiveSession(json: string, sessionId: string): LiveSession | undefined {
  let entries: unknown;
  try {
    entries = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(entries)) return undefined;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (record.sessionId !== sessionId) continue;
    if (record.kind === 'background' && typeof record.id === 'string') {
      return { kind: 'background', id: record.id };
    }
    if (record.kind === 'interactive') return { kind: 'interactive' };
  }
  return undefined;
}

export const claudeCodeLaunch: HarnessLaunch = {
  command(plan, passthrough = []) {
    return {
      command: 'claude',
      args: [
        ...modeArguments(plan),
        ...(plan.name ? ['--name', plan.name] : []),
        '--append-system-prompt-file',
        plan.systemAppend.path,
        ...plan.dirs.flatMap((directory) => ['--add-dir', directory]),
        ...(plan.model ? ['--model', plan.model] : []),
        ...(plan.pluginDirectory ? ['--plugin-dir', plan.pluginDirectory] : []),
        '--mcp-config',
        JSON.stringify({ mcpServers: plan.mcp }),
        ...passthrough,
      ],
      // Repos are added directories: without it Claude Code skips their CLAUDE.md.
      env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' },
    };
  },
  liveSession(sessionId, env = process.env) {
    const result = spawnSync('claude', ['agents', '--json'], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: AGENTS_TIMEOUT_MILLISECONDS,
    });
    if (result.error || result.status !== 0 || !result.stdout) return undefined;
    return claudeLiveSession(result.stdout, sessionId);
  },
  attachCommand(id) {
    return { command: 'claude', args: ['attach', id], env: {} };
  },
  // Claude Code keeps each conversation under a project directory derived from its cwd.
  transcriptFiles(session, env = process.env) {
    if (!session.cwd) return [];
    const project = claudeProjectFolder(session.cwd, env);
    return [join(project, `${session.id}.jsonl`), join(project, session.id)].filter((path) =>
      existsSync(path),
    );
  },
  readTranscript: readClaudeTranscript,
  transcriptUsage: claudeTranscriptUsage,
  lastContext: claudeLastContext,
  // Claude Code writes no transcript before the first message. Every project directory is
  // searched, so a conversation filed under another cwd is never shadowed by a fresh one.
  hasConversation(session, env = process.env) {
    const projects = projectsDirectory(env);
    if (!existsSync(projects)) return false;
    return readdirSync(projects).some((project) =>
      existsSync(join(projects, project, `${session.id}.jsonl`)),
    );
  },
  continues(parent, childId, env = process.env) {
    if (!parent.cwd) return false;
    const project = claudeProjectFolder(parent.cwd, env);
    return continuesConversation(
      join(project, `${parent.id}.jsonl`),
      join(project, `${childId}.jsonl`),
      parent.id,
      childId,
    );
  },
  renameInstruction(name) {
    return `Ask the human to run /rename ${name} in Claude Code so the titles match.`;
  },
};
