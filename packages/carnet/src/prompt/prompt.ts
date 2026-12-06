import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Workspace } from '../workspace/workspace.ts';
import { corePromptPath, promptsDirectory } from '../paths.ts';
import { shortId, type SessionKind } from '../sessions.ts';
import { CORE_RULES } from './core-rules.ts';
import { CLAUDE_NATIVE_FILES, contextAppend, workspaceContext } from '../context-files.ts';

export const PROMPT_FILE = 'prompt.md';

export interface PromptSession {
  id: string;
  name: string | null;
  kind: SessionKind;
}

export interface AssembledPrompt {
  text: string;
  version: string;
}

export interface AppendPromptFile {
  path: string;
  version: string;
}

function readIfPresent(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const content = readFileSync(path, 'utf8').trim();
  return content || undefined;
}

export function baseRules(env: NodeJS.ProcessEnv = process.env): string {
  return readIfPresent(corePromptPath(env)) ?? CORE_RULES;
}

export function workspaceRules(workspace: Workspace | null): string | undefined {
  return workspace ? readIfPresent(join(workspace.definition, PROMPT_FILE)) : undefined;
}

export function rulesText(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const extra = workspaceRules(workspace);
  const base = `Rucher rules, always follow them:\n${baseRules(env)}`;
  return extra && workspace
    ? `${base}\n\nRules of the ${workspace.name} workspace:\n${extra}`
    : base;
}

// The workspace instructions themselves reach Claude Code through the run directory's CLAUDE.md.
export function contextText(workspace: Workspace | null): string {
  if (!workspace) return '';
  const context = workspaceContext(workspace, {
    nativeFiles: CLAUDE_NATIVE_FILES,
    workspaceText: false,
  });
  return contextAppend(context, { workspace: false, repoFiles: false });
}

function instructionsText(workspace: Workspace | null, env: NodeJS.ProcessEnv): string {
  const context = contextText(workspace);
  return context ? `${rulesText(workspace, env)}\n\n${context}` : rulesText(workspace, env);
}

// The identity block is left out so that renaming a session doesn't read as a rules change.
export function rulesVersion(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return createHash('sha256').update(instructionsText(workspace, env)).digest('hex').slice(0, 12);
}

export function assemblePrompt(
  workspace: Workspace | null,
  session: PromptSession,
  env: NodeJS.ProcessEnv = process.env,
): AssembledPrompt {
  const label = session.name ?? shortId(session.id);
  const identity = workspace
    ? `This is the Rucher session ${label} (${session.kind}) of the ${workspace.name} workspace.`
    : `This is the Rucher session ${label} (${session.kind}), outside any workspace.`;
  return {
    text: `${instructionsText(workspace, env)}\n\n${identity}\n`,
    version: rulesVersion(workspace, env),
  };
}

export function appendPromptFile(
  workspace: Workspace | null,
  session: PromptSession,
  env: NodeJS.ProcessEnv = process.env,
): AppendPromptFile {
  const { text, version } = assemblePrompt(workspace, session, env);
  const directory = promptsDirectory(env);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${session.id}.md`);
  writeFileSync(path, text);
  return { path, version };
}

export function compactReminder(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `The conversation was just compacted and this session was not started by rucher, so its system prompt no longer holds the Rucher rules. ${instructionsText(workspace, env)}`;
}

export function outsideRucherContext(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `This session was started without rucher, so its system prompt does not hold the Rucher rules. ${instructionsText(workspace, env)}`;
}

export const OUTSIDE_RUCHER_NOTICE =
  'rucher: session started without rucher, the Rucher rules are not in its system prompt (use rucher new, tmp or resume)';

export const RULES_UPDATED_NOTICE =
  'rucher: rules updated, will apply after the next compaction or in a new session';

export const SUBAGENT_RULES =
  'Rucher rules for sub-agents: never commit, push or stash. When your task asks for a report, write it to the file it names. If your prompt names you as a Carnet agent, follow the contract of its kind, call agent_update at meaningful progress and agent_done as your last tool action, then reply with one line.';
