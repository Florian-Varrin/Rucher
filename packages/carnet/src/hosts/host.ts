import { CarnetError } from '../errors.ts';
import type { Workspace } from '../workspace/locate.ts';
import type { Session } from '../sessions.ts';
import { claudeCode } from './claude-code.ts';
import type { UndoStep } from '../workspace/undo.ts';

export interface HostSessionPayload {
  session_id: string;
  cwd?: string | undefined;
  source?: string | undefined;
  session_title?: string | undefined;
}

export interface HostPromptPayload {
  session_id: string;
  cwd?: string | undefined;
  session_title?: string | undefined;
  transcript_path?: string | undefined;
}

export interface HostSubagentPayload {
  session_id: string;
  agent_id: string;
  agent_type?: string | undefined;
  cwd?: string | undefined;
  description?: string | undefined;
  agent_transcript_path?: string | undefined;
}

export interface HostStopPayload {
  session_id: string;
  cwd?: string | undefined;
  failed: boolean;
}

export interface HostSessionEndPayload {
  session_id: string;
  cwd?: string | undefined;
  reason?: string | undefined;
}

export interface HostToolPayload {
  session_id: string;
  cwd?: string | undefined;
  tool_name?: string | undefined;
  agent_id?: string | undefined;
  agent_type?: string | undefined;
  path?: string | undefined;
  file_path?: string | undefined;
  command?: string | undefined;
  // An Agent call's subagent type, and the agent names it may launch: description, then prompt.
  subagent_type?: string | undefined;
  launched_names?: string[] | undefined;
}

export interface ResumeCommand {
  command: string;
  args: string[];
}

export interface LaunchOptions {
  name?: string | null | undefined;
  appendPromptFile?: string | undefined;
  passthrough?: readonly string[] | undefined;
  directories?: readonly string[] | undefined;
}

export interface HostRender {
  written: string[];
  removed: string[];
}

export interface RelocatedFolder {
  from: string;
  to: string;
}

export interface ProjectRelocation {
  moves: RelocatedFolder[];
  // In the order applied, so they undo in reverse.
  undo: UndoStep[];
}

export interface Host {
  id: string;
  displayName: string;
  processId(env: NodeJS.ProcessEnv): number | null;
  sessionIdFromEnvironment(env: NodeJS.ProcessEnv): string | undefined;
  projectDirectory(env: NodeJS.ProcessEnv): string | undefined;
  parseSessionPayload(json: string): HostSessionPayload;
  parseStopPayload(json: string): HostStopPayload;
  parsePromptPayload(json: string): HostPromptPayload;
  parseSubagentPayload(json: string): HostSubagentPayload;
  parseSessionEndPayload(json: string): HostSessionEndPayload;
  parseToolPayload(json: string): HostToolPayload;
  subagentNames(payload: HostSubagentPayload): string[];
  subagentInheritsContext(payload: HostSubagentPayload): boolean;
  rendersSystemPrompt(source: string): boolean;
  promptTitle(payload: HostPromptPayload): string | undefined;
  launchCommand(sessionId: string, options?: LaunchOptions): ResumeCommand;
  resumeCommand(session: Session, options?: LaunchOptions): ResumeCommand;
  forkCommand(parent: Session, options?: LaunchOptions): ResumeCommand;
  renameInstruction(name: string): string;
  transcriptFiles(session: Session, env?: NodeJS.ProcessEnv): string[];
  hasConversation(session: Session, env?: NodeJS.ProcessEnv): boolean;
  // True when the host carried the parent's conversation on under childId, rather than forking it.
  continues(parent: Session, childId: string, env?: NodeJS.ProcessEnv): boolean;
  renderRunDirectory(workspace: Workspace): HostRender;
  // The host's own files kept per run directory, moved when a workspace is renamed.
  relocateProject?(
    from: string,
    to: string,
    env: NodeJS.ProcessEnv,
    mode?: 'move' | 'merge',
  ): ProjectRelocation | null;
  moveTrust?(from: string, to: string | null, env: NodeJS.ProcessEnv): boolean;
}

export const DEFAULT_HOST = 'claude-code';

const HOSTS: Readonly<Record<string, Host>> = { [claudeCode.id]: claudeCode };

export function allHosts(): Host[] {
  return Object.values(HOSTS);
}

export function hostById(id: string): Host {
  const host = HOSTS[id];
  if (!host) {
    throw new CarnetError(
      'UNKNOWN_HOST',
      `Unknown host "${id}" (available: ${Object.keys(HOSTS).join(', ')})`,
    );
  }
  return host;
}
