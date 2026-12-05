import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LaunchPlan } from '../launch-plan.ts';
import type { LaunchHost } from './host.ts';
import {
  claudeProjectFolder,
  continuesConversation,
  projectsDirectory,
} from './claude-code-store.ts';
import { readClaudeTranscript } from './claude-code-transcript.ts';
import { claudeLastContext, claudeTranscriptUsage } from './claude-code-usage.ts';

function modeArguments(plan: LaunchPlan): string[] {
  if (plan.mode === 'fork') return ['--resume', plan.parentId ?? '', '--fork-session'];
  if (plan.mode === 'resume') return ['--resume', plan.sessionId ?? ''];
  return ['--session-id', plan.sessionId ?? ''];
}

export const claudeCodeLaunch: LaunchHost = {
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
        ...passthrough,
      ],
      // Repos are added directories: without it Claude Code skips their CLAUDE.md.
      env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' },
    };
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
