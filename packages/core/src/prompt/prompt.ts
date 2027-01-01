import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Workspace } from '../workspace/workspace.ts';
import {
  corePromptPath,
  exists,
  mkdir,
  promptsDirectory,
  readFile,
  writeFile,
} from '@rucher/system';
import { shortId, type SessionKind } from '@rucher/carnet';
import { CORE_RULES, SERVER_RULES } from '@rucher/config';
import { type InterfaceId, type Mode, modeOf } from '@rucher/protocol';
import { withDomainRules } from '../domains.ts';
import { contextAppend, globalRulesText, workspaceContext } from '../context-files.ts';
import { levelsRule } from '../levels.ts';
import { BRIEF_WRITING_RULE, HEAVY_COMMAND_RULE } from '@rucher/render';

export const PROMPT_FILE = 'prompt.md';

export interface PromptSession {
  id: string;
  name: string | null;
  kind: SessionKind;
  interface?: string | undefined;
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
  if (!exists(path)) return undefined;
  const content = readFile(path).trim();
  return content || undefined;
}

// The user's prompt.md replaces rules written for an interactive main, not the server's.
export function baseRules(
  env: NodeJS.ProcessEnv = process.env,
  mode: Mode = 'interactive',
): string {
  if (mode === 'server') return `${withDomainRules('server', SERVER_RULES)}\n${HEAVY_COMMAND_RULE}`;
  return readIfPresent(corePromptPath(env)) ?? withDomainRules('core', CORE_RULES);
}

export function workspaceRules(workspace: Workspace | null): string | undefined {
  return workspace ? readIfPresent(join(workspace.definition, PROMPT_FILE)) : undefined;
}

export function rulesText(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
  mode: Mode = 'interactive',
): string {
  const extra = workspaceRules(workspace);
  const global = globalRulesText(env);
  const levels = mode === 'server' ? `\n\n${levelsRule(env)}` : '';
  const base = `Rucher rules:\n${baseRules(env, mode)}\n\n${BRIEF_WRITING_RULE}${levels}`;
  const withGlobal = global ? `${base}\n\n${global}` : base;
  return extra && workspace
    ? `${withGlobal}\n\nRules of the ${workspace.name} workspace:\n${extra}`
    : withGlobal;
}

// The workspace instructions reach the main through the run directory's CLAUDE.md, in both modes.
export function contextText(workspace: Workspace | null): string {
  if (!workspace) return '';
  const context = workspaceContext(workspace, {
    nativeFiles: [],
    workspaceText: false,
  });
  return contextAppend(context, { workspace: false, repoFiles: true });
}

function instructionsText(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv,
  mode: Mode = 'interactive',
): string {
  const rules = rulesText(workspace, env, mode);
  const context = contextText(workspace);
  return context ? `${rules}\n\n${context}` : rules;
}

// The identity block is left out so that renaming a session doesn't read as a rules change.
export function rulesVersion(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv = process.env,
  mode: Mode = 'interactive',
): string {
  return createHash('sha256')
    .update(instructionsText(workspace, env, mode))
    .digest('hex')
    .slice(0, 12);
}

function modeOfSession(session: PromptSession): Mode {
  return session.interface ? modeOf(session.interface as InterfaceId) : 'interactive';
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
  const mode = modeOfSession(session);
  return {
    text: `${instructionsText(workspace, env, mode)}\n\n${identity}\n`,
    version: rulesVersion(workspace, env, mode),
  };
}

export function appendPromptFile(
  workspace: Workspace | null,
  session: PromptSession,
  env: NodeJS.ProcessEnv = process.env,
): AppendPromptFile {
  const { text, version } = assemblePrompt(workspace, session, env);
  const directory = promptsDirectory(env);
  mkdir(directory, { recursive: true });
  const path = join(directory, `${session.id}.md`);
  writeFile(path, text);
  return { path, version };
}

export const RULES_UPDATED_NOTICE =
  'rucher: rules updated, will apply after the next compaction or in a new session';

export const SUBAGENT_RULES =
  "Rucher rules for sub-agents: don't commit, push or stash; the human does. A report your task asks for goes to the file it names. If your prompt names you as a Carnet agent, follow its kind's contract: agent_update at meaningful progress, agent_done as your last tool action, then a one-line reply.";
